<?php
namespace Cdash;

/**
 * GeoSync: make every Place's derived values, and every Document's copies of
 * its Place, true again.
 *
 *   Place     placeItem value and title, from houseNum, streetName, placeName;
 *             streetSort, from streetName and houseNum
 *   Document  point, from its Place's point;
 *             dcterms:title value and title, "<placeItem> - <dcterms:type>";
 *             streetSort, the Place's plus dcterms:type;
 *             every DOCUMENT_INHERITS property, copied from its Place
 *
 * Set-based SQL over the working tables, all in one transaction: a failure
 * part-way leaves nothing half-applied. (The old script deleted every copied
 * value and then re-inserted them, statement by statement, outside a
 * transaction.)
 *
 * Copies are synced by difference: a Document value is removed only when its
 * Place has no identical value, and added only when the Document lacks it.
 * Identical means exactly the same type, value, language, URI and linked
 * resource, and a copy keeps the Place value's type and visibility. The
 * comparison goes through temporary tables (see syncInherited()). So an unchanged
 * collection reports no changes, and value IDs do not churn on every run.
 *
 * A derived value that comes out NULL -- a Place with no streetName, a
 * Document with no Place -- is left alone rather than written, where the old
 * script blanked the title.
 *
 * Scoped by Place IDs when given (see WorkingTables). Writes directly, so it
 * bypasses Omeka: the caller must re-index full-text search afterwards when
 * anything changed (see geosync.php).
 */
class Sync
{
    /**
     * Properties every Document copies from its Place, by term. The copies
     * are what let search facets on these properties select Documents too:
     * a facet counts values on the items themselves, and cannot follow the
     * cdash:placeItem link. Adding a property here is all it takes.
     */
    public const DOCUMENT_INHERITS = [
        'cdash:Neighborhood' => 'Neighborhood',
        'cdash:chcDist' => 'Survey Area',
        'cdash:placeType' => 'Place Type',
    ];

    /**
     * @param int[]|null $placeIds
     * @return array{places:int, documents:int, changes:array<string,int>, changed:int}
     */
    public static function run(Db $db, Schema $s, ?array $placeIds = null): array
    {
        WorkingTables::build($db, $s, $placeIds);
        // Each Document's Places, once (tmp_docs has a row per dcterms:type).
        $db->execute('DROP TEMPORARY TABLE IF EXISTS tmp_docmap');
        $db->execute('CREATE TEMPORARY TABLE tmp_docmap (INDEX (doc_id), INDEX (place_id))
            SELECT DISTINCT doc_id, place_id FROM tmp_docs');
        $summary = [
            'places' => (int) $db->scalar('SELECT COUNT(*) FROM tmp_places'),
            'documents' => (int) $db->scalar('SELECT COUNT(*) FROM tmp_docs'),
        ];

        $changes = $db->transactional(function (Db $db) use ($s) {
            $changes = [];
            foreach (self::steps($s) as $label => $sql) {
                $changes[$label] = $db->execute($sql);
            }
            foreach (self::DOCUMENT_INHERITS as $term => $name) {
                [$removed, $added] = self::syncInherited($db, $s->property($term));
                $changes["$name values removed from Documents"] = $removed;
                $changes["$name values copied to Documents"] = $added;
            }
            return $changes;
        });

        $summary['changes'] = $changes;
        $summary['changed'] = array_sum($changes);
        return $summary;
    }

    /** The derived-value updates, in order, keyed by what they report. */
    private static function steps(Schema $s): array
    {
        $placeItem = $s->property('cdash:placeItem');
        $streetSort = $s->property('cdash:streetSort');
        $title = $s->property('dcterms:title');
        return [
            // An unchanged point is byte-identical, so it does not count. A
            // Document with no point is not given one; GeoAudit reports it.
            'Document points moved to their Place' =>
                "UPDATE mapping_feature
                 JOIN tmp_docs ON mapping_feature.item_id = tmp_docs.doc_id
                   AND tmp_docs.lat IS NOT NULL AND tmp_docs.lng IS NOT NULL
                 SET mapping_feature.geography = POINT(tmp_docs.lng, tmp_docs.lat)
                 WHERE ST_GeometryType(mapping_feature.geography) = 'POINT'",
            'Place Item values updated on Places' =>
                "UPDATE value JOIN tmp_places ON value.resource_id = tmp_places.place_id
                 SET value.value = tmp_places.placeItem
                 WHERE value.property_id = $placeItem AND tmp_places.placeItem IS NOT NULL",
            'Place titles updated' =>
                "UPDATE resource JOIN tmp_places ON resource.id = tmp_places.place_id
                 SET resource.title = tmp_places.placeItem
                 WHERE tmp_places.placeItem IS NOT NULL",
            'Title values updated on Documents' =>
                "UPDATE value JOIN tmp_docs ON value.resource_id = tmp_docs.doc_id
                 SET value.value = tmp_docs.doctitle
                 WHERE value.property_id = $title AND tmp_docs.doctitle IS NOT NULL",
            'Document titles updated' =>
                "UPDATE resource JOIN tmp_docs ON resource.id = tmp_docs.doc_id
                 SET resource.title = tmp_docs.doctitle
                 WHERE tmp_docs.doctitle IS NOT NULL",
            'StreetSort updated on Places' =>
                "UPDATE value JOIN tmp_places ON value.resource_id = tmp_places.place_id
                 SET value.value = tmp_places.streetSort
                 WHERE value.property_id = $streetSort AND tmp_places.streetSort IS NOT NULL",
            'StreetSort updated on Documents' =>
                "UPDATE value JOIN tmp_docs ON value.resource_id = tmp_docs.doc_id
                 SET value.value = tmp_docs.streetSort
                 WHERE value.property_id = $streetSort AND tmp_docs.streetSort IS NOT NULL",
        ];
    }

    /**
     * A value's identity as a 16-byte hash: every part Omeka stores of it
     * except where it is (type, value, language, URI, linked resource).
     * Exact, byte for byte: a copy must be the Place's value as it is, so
     * one differing only in case or trailing spaces is replaced. Each part is
     * marked present ("=") or NULL ("~"), so NULL and '' never match.
     */
    private static function hash(string $t): string
    {
        $parts = [];
        foreach (['type', 'value', 'lang', 'uri', 'value_resource_id'] as $col) {
            $parts[] = "IFNULL(CONCAT('=', $t.$col), '~')";
        }
        return 'UNHEX(MD5(CONCAT_WS(0x1f, ' . implode(', ', $parts) . ')))';
    }

    /**
     * Sync one inherited property: remove each Document value of property $p
     * that none of its Places has, then copy over each Place value the
     * Document lacks. Returns [removed, added].
     *
     * Never joins `value` to itself. That version (a DELETE ... LEFT JOIN
     * value pv, comparing every column with <=>) ran for hours on a
     * production-sized database while the old delete-all/insert-all script
     * took 37 s: on ~13M rows MySQL looked the Place's values up by property,
     * so each Document value scanned every value of that property. Instead the
     * Places' and Documents' values of $p are copied once into small temporary
     * tables, keyed by item and hash(), and compared there through indexes.
     *
     * A Document linked to two Places keeps a value either of them has. A
     * Document with no Place keeps none. MySQL cannot open a temporary table
     * twice in one statement, so each appears at most once per statement.
     */
    private static function syncInherited(Db $db, int $p): array
    {
        foreach (['tmp_pv', 'tmp_dv', 'tmp_stale'] as $t) {
            $db->execute("DROP TEMPORARY TABLE IF EXISTS $t");
        }
        // Indexes are declared in CREATE, not added by ALTER TABLE, which
        // would commit the transaction this runs in.
        $db->execute("CREATE TEMPORARY TABLE tmp_pv (INDEX (place_id, h))
            SELECT pv.id AS value_id, pv.resource_id AS place_id, " . self::hash('pv') . " AS h
            FROM (SELECT DISTINCT place_id FROM tmp_docmap WHERE place_id IS NOT NULL) places
            JOIN value pv ON pv.resource_id = places.place_id AND pv.property_id = $p");
        $db->execute("CREATE TEMPORARY TABLE tmp_dv (INDEX (doc_id, h))
            SELECT dv.id AS value_id, dv.resource_id AS doc_id, " . self::hash('dv') . " AS h
            FROM (SELECT DISTINCT doc_id FROM tmp_docmap) docs
            JOIN value dv ON dv.resource_id = docs.doc_id AND dv.property_id = $p");
        $db->execute("CREATE TEMPORARY TABLE tmp_stale (PRIMARY KEY (value_id))
            SELECT dv.value_id FROM tmp_dv dv
            WHERE NOT EXISTS (
                SELECT 1 FROM tmp_docmap m JOIN tmp_pv pv ON pv.place_id = m.place_id AND pv.h = dv.h
                WHERE m.doc_id = dv.doc_id)");
        $removed = $db->execute('DELETE v FROM value v JOIN tmp_stale s ON s.value_id = v.id');

        // tmp_dv still lists the removed values; harmless, since a removed
        // value matched none of its Places' values, so none of them is
        // mistaken for one the Document already has.
        $added = $db->execute("INSERT INTO value (resource_id, property_id, value_resource_id, type, lang, value, uri, is_public)
            SELECT DISTINCT m.doc_id, v.property_id, v.value_resource_id, v.type, v.lang, v.value, v.uri, v.is_public
            FROM tmp_docmap m
            JOIN tmp_pv pv ON pv.place_id = m.place_id
            JOIN value v ON v.id = pv.value_id
            WHERE NOT EXISTS (SELECT 1 FROM tmp_dv dv WHERE dv.doc_id = m.doc_id AND dv.h = pv.h)");

        foreach (['tmp_pv', 'tmp_dv', 'tmp_stale'] as $t) {
            $db->execute("DROP TEMPORARY TABLE IF EXISTS $t");
        }
        return [$removed, $added];
    }
}
