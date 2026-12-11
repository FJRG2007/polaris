-- Hospitality: drinks are made at the bar. A category is routed to the
-- kitchen unless someone picks otherwise, so every "Refrescos" or "Cervezas"
-- created before this sent its tickets to the kitchen. From now on a new
-- category starts at the route its name suggests (model/stations defaultRoute);
-- this moves the existing drinks categories the same way, once.
--
-- What it never overrides:
-- - a category routed anywhere but the default 'kitchen' (bar, direct, a
--   station of the venue's own): that was picked by someone;
-- - a product with its own route: only the category's route changes;
-- - a name that mixes food and drink ("Tapas y bebidas", "Cafes y postres");
-- - every category at all, if any venue that has stations has no bar station:
--   that venue's drinks would stop printing in its kitchen and be served
--   directly instead, and categories are shared between venues.
--
-- The word lists are DRINK_WORDS and FOOD_WORDS of model/stations.ts, matched
-- as whole words of the name with accents taken off; a test keeps them equal.
-- Each venue's audit log records which categories moved, so the change is
-- traceable and reversible: set "station" back to 'kitchen' for the ids in the
-- 'category.route' event's payload.

WITH changed AS (
    UPDATE "HospitalityCategory" c
    SET "station" = 'bar'
    WHERE c."station" = 'kitchen'
      AND lower(translate(c."name", 'ÁÉÍÓÚÜÑÀÈÌÒÙÂÊÎÔÛÇáéíóúüñàèìòùâêîôûç', 'AEIOUUNAEIOUAEIOUCaeiouunaeiouaeiouc')) ~ '\m(drink|drinks|beverage|beverages|bebida|bebidas|refresco|refrescos|soda|sodas|beer|beers|cerveza|cervezas|canas|wine|wines|vino|vinos|cava|cavas|champagne|champan|cocktail|cocktails|coctel|cocteles|combinados|copas|licor|licores|spirits|liquors|gin|gins|ginebras|whisky|whiskies|rones|vermut|vermu|vermouth|coffee|coffees|cafe|cafes|cafeteria|infusiones|tea|teas|zumo|zumos|juice|juices|agua|aguas|water|batidos|smoothies|shakes)\M'
      AND lower(translate(c."name", 'ÁÉÍÓÚÜÑÀÈÌÒÙÂÊÎÔÛÇáéíóúüñàèìòùâêîôûç', 'AEIOUUNAEIOUAEIOUCaeiouunaeiouaeiouc')) !~ '\m(tapa|tapas|racion|raciones|carne|carnes|meat|pescado|pescados|fish|postre|postres|dessert|desserts|plato|platos|dishes|comida|comidas|food|bocadillo|bocadillos|sandwiches|hamburguesas|burgers|ensaladas|salads|entrantes|starters|pizzas|menu|menus|tostadas|desayunos|breakfast)\M'
      AND NOT EXISTS (
          SELECT 1 FROM "HospitalityVenue" v
          WHERE EXISTS (SELECT 1 FROM "HospitalityStation" s WHERE s."venueId" = v."id")
            AND NOT EXISTS (SELECT 1 FROM "HospitalityStation" s WHERE s."venueId" = v."id" AND s."kind" = 'bar')
      )
    RETURNING c."id", c."name"
)
INSERT INTO "HospitalityAuditEvent" ("id", "venueId", "kind", "actorName", "actorKind", "payload")
SELECT gen_random_uuid(), v."id", 'category.route', '', 'system',
       jsonb_build_object('from', 'kitchen', 'to', 'bar', 'categories', (SELECT jsonb_agg(jsonb_build_object('id', ch."id", 'name', ch."name")) FROM changed ch))
FROM "HospitalityVenue" v
WHERE EXISTS (SELECT 1 FROM changed)
-- A second run moves nothing (every category it moved is 'bar' by then), so
-- `changed` is empty and no event is written again; the clause only keeps a
-- retried insert from failing on a row it already wrote.
ON CONFLICT ("id") DO NOTHING;
