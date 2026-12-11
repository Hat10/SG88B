-- Seksjoner i oppskrifter (f.eks. «Bolognese», «Ostesaus», «Montering» i
-- lasagne) — src/lib/recipeSections.ts, RecipeForm/RecipeDetail i
-- src/pages/middag/ og MiddagPopup på Gangskjermen.
--
-- Kjør manuelt i Supabase SQL Editor. Idempotent — trygt å kjøre flere
-- ganger. Appen tåler at dette ikke er kjørt ennå: kolonnen mangler da bare i
-- select('*') (alle oppskrifter vises uten seksjoner, som før), vanlige
-- oppskrifter lagres som før, og bare lagring MED seksjoner feiler — med en
-- feilmelding som peker hit.
--
-- sections: ordnet JSON-array [{ id, title, instructions }, ...]. Tom ⇒
--   ingen seksjoner. Ingrediensene ligger fortsatt i recipes.ingredients og
--   peker på seksjonen sin via et nytt, valgfritt felt sectionId i hvert
--   ingrediens-objekt (ingen skjemaendring nødvendig for det — jsonb).
--   Ingredienser uten sectionId + recipes.instructions er hoveddelen uten
--   overskrift, så alle eksisterende oppskrifter er uendret.

alter table public.recipes add column if not exists sections jsonb not null default '[]';

-- Tabell-GRANT-er dekker nye kolonner automatisk. Gjentatt her (idempotent)
-- i tråd med service-role-grants-migration.sql.
grant select, insert, update, delete on public.recipes to authenticated;
grant select, insert, update, delete on public.recipes to service_role;
