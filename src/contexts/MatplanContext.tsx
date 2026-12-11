import { createContext, useContext, useEffect, useState } from 'react';
import { supabase } from '../lib/supabase';
import { handleukeStart } from '../hooks/useWeeklyBucket';
import { guessCategory } from '../lib/groceryCategories';
import { useSnackbar } from './SnackbarContext';
import type { GroceryUndoSnapshot } from '../lib/groceryUndo';
import { anyTaken, datesInHandleuke, mealDates } from '../lib/middagLeggTil';
import { buildBatchWrites, newBatchId, planUndo, restorePatch, type BasisPlan } from '../lib/basisvarer';
import { fetchAllRows } from '../lib/fetchAllRows';

// PostgREST svarer slik når en kolonne i payloaden ikke finnes (PGRST204,
// «Could not find the 'basis_batch_id' column …»), eller Postgres selv
// (42703 undefined_column) — dvs. at scripts/2026-10-31_basis_batch_id.sql
// ikke er kjørt ennå.
const isMissingBasisColumn = (error: { code?: string; message: string } | null) =>
  !!error && (error.code === 'PGRST204' || error.code === '42703') && /basis_/.test(error.message);

// Samme mønster for recipes.sections (scripts/2026-12-12_recipe_sections.sql).
const isMissingSectionsColumn = (error: { code?: string; message: string } | null) =>
  !!error && (error.code === 'PGRST204' || error.code === '42703') && /sections/.test(error.message);

// Faste enhetsvalg — delt mellom oppskrift-editoren (Ingredient.unit) og
// «Legg til kjøpsfrekvens» i StapleManager (StapleItem.unit), én kilde til
// sannhet i stedet for to separate lister som kan gli fra hverandre.
export const INGREDIENT_UNITS = ['stk', 'g', 'kg', 'dl', 'ml', 'l', 'ts', 'ss', 'klype', 'boks/pakke'] as const;

export interface Ingredient {
  name: string;
  amount: number | null;
  unit: string | null;
  // Besluttet og lagret permanent når oppskriften opprettes/redigeres — IKKE
  // regnet ut på nytt hver gang en middag planlegges (se syncGroceryList).
  // false ⇒ ingrediensen matchet en basisvare (staple_items) og ble aktivt
  // latt stå av; true ⇒ vanlig oppførsel, med på handlelisten. Oppskrifter
  // fra før dette feltet fantes mangler det helt (undefined) — behandles som
  // true i syncGroceryList, se kommentar der for hvorfor.
  onGroceryList?: boolean;
  // Tekstlig intervall (f.eks. "0.5-1") for ingredienser der et enkelt tall
  // ikke passer — typisk krydder ("0.5-1 ts salt"). Nøyaktig én av amount/
  // amountRange er satt, aldri begge; ikke satt (undefined) for oppskrifter
  // fra før dette feltet fantes. Se groupByNameUnit i HandlelisteCard.tsx for
  // hvorfor et intervall aldri summeres numerisk med andre rader.
  amountRange?: string | null;
  // Hvilken RecipeSection ingrediensen hører til. Ikke satt (eller peker på
  // en seksjon som ikke finnes) ⇒ hoveddelen uten overskrift.
  sectionId?: string;
}

export type RecipeSource = 'egen' | 'spoonacular';

/**
 * Del av en oppskrift med egen overskrift, ingrediensliste og fremgangsmåte
 * (f.eks. «Ostesaus» og «Bolognese» i lasagne). Lagret som en ordnet JSON-
 * array i recipes.sections (scripts/2026-12-12_recipe_sections.sql).
 *
 * Ingrediensene ligger fortsatt i den ene flate recipes.ingredients-arrayen
 * (handlelisten, søk osv. bryr seg ikke om seksjoner) og peker hit via
 * Ingredient.sectionId. Ingredienser uten (gyldig) sectionId, sammen med
 * recipes.instructions, er «hoveddelen» uten overskrift — som alltid vises
 * først. En oppskrift uten seksjoner er bare en hoveddel, akkurat som før.
 * Se lib/recipeSections.ts for gruppering.
 */
export interface RecipeSection {
  id: string;
  title: string;
  instructions: string | null;
}

export interface Recipe {
  id: string;
  name: string;
  ingredients: Ingredient[];
  /** Tom ⇒ ingen seksjoner (vanlig oppskrift). */
  sections: RecipeSection[];
  cookTimeMinutes: number | null;
  instructions: string | null;
  tags: string[];
  source: RecipeSource;
}

export interface MealPlanEntry {
  id: string;
  date: string;       // yyyy-mm-dd
  recipeId: string;
}

export interface StapleItem {
  id: string;
  name: string;
  amount: number | null;
  unit: string | null;
  // null = ingen kjøpsfrekvens definert — ren referanse i lista, forfaller
  // aldri (se isStapleDue). Atskilt fra en eksplisitt verdi som 1 ("hver uke").
  intervalWeeks: number | null;
  lastBoughtAt: string | null;
  postponedUntil: string | null;
}

export interface GroceryItem {
  id: string;
  name: string;
  amount: number | null;
  // Kopiert fra Ingredient.amountRange (se der) når raden stammer fra en
  // oppskrift-ingrediens med intervall — alltid null for basisvare- og
  // frittstående rader, som aldri har hatt et intervall å arve.
  amountRange: string | null;
  unit: string | null;
  done: boolean;
  // Satt av toggleGroceryItem() når raden markeres kjøpt, nullstilt hvis
  // avhukingen angres. Brukes til å avgrense «Vis handlet» til inneværende
  // handleuke (se HandlelisteCard.tsx) — rader avhuket i en tidligere
  // handleuke skal ikke ligge og hope seg opp der.
  doneAt: string | null;
  mealPlanId: string | null;
  stapleItemId: string | null;
  // Butikkavdeling — foreslått av guessCategory() (src/lib/groceryCategories.ts)
  // eller et tidligere brukerstyrt valg (grocery_category_overrides) når raden
  // opprettes, null hvis ingen nøkkelord traff. Vist/redigerbar i Handlemodus
  // (ShoppingMode.tsx). Ren tekst uten fast sett verdier i databasen — den
  // kanoniske lista lever i GROCERY_CATEGORIES, ikke i et CHECK-constraint.
  category: string | null;
  // Satt når raden ble lagt til (eller gjenaktivert) av «Legg til basisvarer
  // for neste uke» — én uuid (v7, se newBatchId i src/lib/basisvarer.ts) per
  // innsetting, felles for alle radene i den. Grunnlaget for «Angre». null for
  // alt annet, og alltid null hvis scripts/2026-10-31_basis_batch_id.sql ikke
  // er kjørt ennå (kolonnen mangler da i select('*')) — angring er da skjult.
  basisBatchId: string | null;
  // Bare satt sammen med basisBatchId, for en rad som var AVHUKET før
  // innsettingen gjenaktiverte den (én rad per basisvare, se
  // grocery_items_staple_uidx): den gamle done_at, som angring skriver
  // tilbake i stedet for å slette raden. null ⇒ raden var ny, slettes.
  basisPrevDoneAt: string | null;
}

export type AddBasisBatchResult = { added: number; batchId: string | null };
export type UndoBasisBatchResult = { removed: number; kept: number };

export type AddMealDaysResult = { ok: true } | { ok: false; reason: 'taken' | 'error' };

interface MatplanCtx {
  recipes: Recipe[];
  mealPlan: MealPlanEntry[];
  stapleItems: StapleItem[];
  groceryItems: GroceryItem[];
  loading: boolean;
  /** false ⇒ lagringen feilet (feilmeldingen er allerede vist). */
  addRecipe: (r: Omit<Recipe, 'id'>) => Promise<boolean>;
  updateRecipe: (id: string, patch: Partial<Omit<Recipe, 'id'>>) => Promise<boolean>;
  removeRecipe: (id: string) => Promise<void>;
  restoreRecipe: (r: Recipe) => Promise<void>;
  setMealPlan: (date: string, recipeId: string) => Promise<void>;
  clearMealPlan: (date: string) => Promise<void>;
  /** Legger samme oppskrift på `days` påfølgende ledige dager fra `date` (Gangskjerm). Overskriver aldri. */
  addMealDays: (date: string, recipeId: string, days: number) => Promise<AddMealDaysResult>;
  /** Legger inn flere (dato, oppskrift)-par i én operasjon («Foreslå uke»). Kun ledige dager, overskriver aldri. */
  addMealEntries: (entries: { date: string; recipeId: string }[]) => Promise<AddMealDaysResult>;
  addStaple: (s: Omit<StapleItem, 'id'>) => Promise<void>;
  updateStaple: (id: string, patch: Partial<Omit<StapleItem, 'id'>>) => Promise<void>;
  removeStaple: (id: string) => Promise<void>;
  restoreStaple: (s: StapleItem) => Promise<void>;
  /** Genererer manglende handlelistevarer for denne uken (planlagte middager + forfalte basisvarer). Idempotent. */
  syncGroceryList: () => Promise<void>;
  /** Legger til handlelisterader for ÉN bestemt middag med det samme, uavhengig av handleukeStart()-vinduet. Idempotent. */
  addMealToGroceryListNow: (mealPlanId: string) => Promise<void>;
  /** Legger til (eller reaktiverer) handlelisteraden for ÉN bestemt basisvare med det samme, uavhengig av om den er forfalt nå. Flipper en avhuket rad tilbake til done: false. Returnerer true hvis raden ble lagret. */
  addStapleToGroceryListNow: (stapleId: string) => Promise<boolean>;
  /** «Legg til basisvarer for neste uke»: setter inn/gjenaktiverer alle radene i planen i én upsert med felles basis_batch_id. batchId er null hvis kolonnen mangler (migrering ikke kjørt) — da finnes ingen angring. null ved feil. */
  addBasisBatch: (plan: BasisPlan) => Promise<AddBasisBatchResult | null>;
  /** Angrer én basisvare-innsetting: sletter nye rader og setter gjenaktiverte tilbake til avhuket — bare de som ikke er krysset av. null ved feil. */
  undoBasisBatch: (batchId: string) => Promise<UndoBasisBatchResult | null>;
  /** Frittstående dagligvare — ikke koblet til en middag eller basisvare. */
  addGroceryItem: (input: { name: string; amount: number | null }) => Promise<void>;
  setGroceryAmount: (id: string, amount: number) => Promise<void>;
  /** Overstyrer kategorien for ALLE rader med samme varenavn (case-insensitivt), OG husker valget (grocery_category_overrides) for varenavnet fremover — se Handlemodus. */
  setGroceryCategory: (id: string, category: string) => Promise<void>;
  toggleGroceryItem: (id: string) => Promise<void>;
  /** Setter radene (og tilhørende basisvarer) tilbake til tilstanden i opptakene — brukes av Angre på Gangskjerm. Rører ikke navn/mengde/enhet/created_at. */
  restoreGroceryItems: (snapshots: GroceryUndoSnapshot[]) => Promise<void>;
  removeGroceryItem: (id: string) => Promise<void>;
}

const noop = async () => {};

const MatplanContext = createContext<MatplanCtx>({
  recipes: [], mealPlan: [], stapleItems: [], groceryItems: [], loading: true,
  addRecipe: async () => false, updateRecipe: async () => false, removeRecipe: noop, restoreRecipe: noop,
  setMealPlan: noop, clearMealPlan: noop, addMealDays: async () => ({ ok: false, reason: 'error' }), addMealEntries: async () => ({ ok: false, reason: 'error' }),
  addStaple: noop, updateStaple: noop, removeStaple: noop, restoreStaple: noop,
  syncGroceryList: noop, addMealToGroceryListNow: noop, addStapleToGroceryListNow: async () => false, addBasisBatch: async () => null, undoBasisBatch: async () => null, addGroceryItem: noop, setGroceryAmount: noop, setGroceryCategory: noop,
  toggleGroceryItem: noop, restoreGroceryItems: noop, removeGroceryItem: noop,
});

const recipeFromRow = (r: Record<string, unknown>): Recipe => ({
  id: r.id as string,
  name: r.name as string,
  ingredients: Array.isArray(r.ingredients) ? (r.ingredients as Ingredient[]) : [],
  // Mangler kolonnen (migreringen ikke kjørt) ⇒ undefined ⇒ ingen seksjoner.
  sections: Array.isArray(r.sections) ? (r.sections as RecipeSection[]) : [],
  cookTimeMinutes: (r.cook_time_minutes as number | null) ?? null,
  instructions: (r.instructions as string | null) ?? null,
  tags: Array.isArray(r.tags) ? (r.tags as string[]) : [],
  source: (r.source as RecipeSource) ?? 'egen',
});

const mealPlanFromRow = (r: Record<string, unknown>): MealPlanEntry => ({
  id: r.id as string,
  date: r.date as string,
  recipeId: r.recipe_id as string,
});

const stapleFromRow = (r: Record<string, unknown>): StapleItem => ({
  id: r.id as string,
  name: r.name as string,
  amount: r.amount == null ? null : Number(r.amount),
  unit: (r.unit as string | null) ?? null,
  intervalWeeks: r.interval_weeks == null ? null : Number(r.interval_weeks),
  lastBoughtAt: (r.last_bought_at as string | null) ?? null,
  postponedUntil: (r.postponed_until as string | null) ?? null,
});

const groceryFromRow = (r: Record<string, unknown>): GroceryItem => ({
  id: r.id as string,
  name: r.name as string,
  amount: r.amount == null ? null : Number(r.amount),
  amountRange: (r.amount_range as string | null) ?? null,
  unit: (r.unit as string | null) ?? null,
  done: !!r.done,
  doneAt: (r.done_at as string | null) ?? null,
  mealPlanId: (r.meal_plan_id as string | null) ?? null,
  stapleItemId: (r.staple_item_id as string | null) ?? null,
  category: (r.category as string | null) ?? null,
  basisBatchId: (r.basis_batch_id as string | null | undefined) ?? null,
  basisPrevDoneAt: (r.basis_prev_done_at as string | null | undefined) ?? null,
});

/**
 * Datoene (yyyy-mm-dd) fra og med gitt startdato til og med 6 dager senere.
 * Anker-agnostisk — bryr seg ikke om startKey er en mandag (osloMondayKey)
 * eller en lørdag (handleukeStart, selve handleuke-syklusen). Kalleren
 * avgjør hvilket 7-dagers vindu det er.
 */
export function weekDates(startKey: string): string[] {
  const [y, m, d] = startKey.split('-').map(Number);
  const start = new Date(Date.UTC(y, m - 1, d));
  return Array.from({ length: 7 }, (_, i) => {
    const dt = new Date(start);
    dt.setUTCDate(dt.getUTCDate() + i);
    return dt.toISOString().slice(0, 10);
  });
}

export const todayKey = () => new Date().toLocaleDateString('sv-SE', { timeZone: 'Europe/Oslo' });

// En basisvare er forfalt når minst intervallet i hele handleuke-sykluser
// (lørdag–fredag) har passert siden handleuken sist kjøpt-datoen falt i —
// IKKE rå dager siden kjøpsdatoen. Kjøper du melk en tirsdag, forfaller den
// derfor ved neste lørdag som starter en ny syklus intervallet unna, ikke
// nøyaktig 7×intervall dager senere — hele husstandens ukentlige basisvarer
// forfaller dermed samtidig, på lørdager, uansett hvilken dag i forrige
// syklus de faktisk ble kjøpt. Ingen definert frekvens (intervalWeeks null)
// ⇒ ren referanse i lista, forfaller aldri av seg selv — uendret fra før
// denne ombyggingen.
export function isStapleDue(s: StapleItem, today: string): boolean {
  if (s.intervalWeeks == null) return false;
  if (s.postponedUntil && s.postponedUntil > today) return false;
  if (!s.lastBoughtAt) return true;

  const lastCycleStart = handleukeStart(new Date(s.lastBoughtAt + 'T00:00:00Z'));
  const nowCycleStart  = handleukeStart(new Date(today + 'T00:00:00Z'));
  // To handleuke-startdatoer er alltid et helt multiplum av 7 dager fra
  // hverandre, så dette blir alltid et eksakt heltall — Math.round er kun
  // samme sikkerhetsmargin den forrige rå-dager-utregningen hadde.
  const cyclesPassed = Math.round(
    (new Date(nowCycleStart + 'T00:00:00Z').getTime() - new Date(lastCycleStart + 'T00:00:00Z').getTime())
    / (7 * 86_400_000)
  );
  return cyclesPassed >= s.intervalWeeks;
}

const addDaysKey = (key: string, n: number): string => {
  const d = new Date(key + 'T00:00:00Z');
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};

// Ikke forfalt nå, men ville vært det i neste handleuke — samme utregning som
// isStapleDue, bare med today skjøvet 7 dager frem (ett helt syklusskifte),
// uten å røre last_bought_at eller annen lagret tilstand. En utsatt-dato midt
// i neste uke regnes likevel som forfalt: det er nøyaktig hva syncGroceryList
// ville gjort fra lørdag av.
export function isStapleDueNextWeek(s: StapleItem, today: string): boolean {
  return !isStapleDue(s, today) && isStapleDue(s, addDaysKey(today, 7));
}

/**
 * Handlelisterader for ÉN planlagt middag — delt av syncGroceryList() (hele
 * ukens middager) og addMealToGroceryListNow() (én bestemt middag, uavhengig
 * av handleuke-vinduet). onGroceryList === false er den eneste ekskluderingen
 * (se Ingredient-typen for hvorfor kun eksplisitt false teller).
 */
function mealRowsFor(mp: MealPlanEntry, recipe: Recipe, resolveCategory: (name: string) => string | null): Record<string, unknown>[] {
  return recipe.ingredients
    .filter(ing => ing.onGroceryList !== false)
    .map(ing => ({
      name: ing.name, amount: ing.amount, amount_range: ing.amountRange ?? null, unit: ing.unit,
      meal_plan_id: mp.id, staple_item_id: null, category: resolveCategory(ing.name),
    }));
}

/**
 * Handlelisterad for ÉN basisvare — delt av syncGroceryList() (alle forfalte)
 * og addStapleToGroceryListNow() (én bestemt, uavhengig av forfall).
 */
export function stapleRowFor(s: StapleItem, resolveCategory: (name: string) => string | null): Record<string, unknown> {
  return {
    name: s.name, amount: s.amount, unit: s.unit, category: resolveCategory(s.name),
    meal_plan_id: null, staple_item_id: s.id, done: false,
  };
}

export function MatplanProvider({ children }: { children: React.ReactNode }) {
  const { notify } = useSnackbar();
  const [recipes,      setRecipes]      = useState<Recipe[]>([]);
  const [mealPlan,     setMealPlanRows] = useState<MealPlanEntry[]>([]);
  const [stapleItems,  setStapleItems]  = useState<StapleItem[]>([]);
  const [groceryItems, setGroceryItems] = useState<GroceryItem[]>([]);
  // Varenavn (lowercased) → brukerstyrt kategori, satt via setGroceryCategory
  // (Handlemodus) — sjekkes FØR guessCategory()-heuristikken når en ny
  // grocery_items-rad genereres, se resolveCategory under. Kun internt brukt
  // her, ikke eksponert i konteksten (ingen andre komponenter trenger å lese
  // selve oppslagstabellen, kun resultatet på hver GroceryItem).
  const [categoryOverrides, setCategoryOverrides] = useState<Map<string, string>>(new Map());
  const [loading,      setLoading]      = useState(true);

  const load = async () => {
    const [{ data: rec }, { data: mp }, { data: st }, { data: gr }, { data: co }] = await Promise.all([
      supabase.from('recipes').select('*').order('name'),
      supabase.from('meal_plan').select('*').order('date'),
      supabase.from('staple_items').select('*').order('name'),
      // Sekundær sortering på id: flere rader fra samme syncGroceryList()-batch
      // (Fra ukens middager / Basisvarer) deler ofte nøyaktig samme created_at
      // (satt av now() i én transaksjon), og en UPDATE (f.eks. avhuking)
      // flytter raden fysisk i tabellen — uten en stabil tiebreaker kunne to
      // etterfølgende henting derfor returnere de tvillingene i ulik rekkefølge,
      // og raden "hoppet" i lista midt i hold-animasjonen i HandlelisteCard.tsx.
      // Hentes i sider — tabellen har over 1000 rader (Supabase sin grense
      // per spørring), se lib/fetchAllRows.ts.
      fetchAllRows<Record<string, unknown>>((from, to) =>
        supabase.from('grocery_items').select('*').order('created_at').order('id').range(from, to)),
      supabase.from('grocery_category_overrides').select('*'),
    ]);
    if (rec) setRecipes(rec.map(recipeFromRow));
    if (mp) setMealPlanRows(mp.map(mealPlanFromRow));
    if (st) setStapleItems(st.map(stapleFromRow));
    if (gr) setGroceryItems(gr.map(groceryFromRow));
    if (co) setCategoryOverrides(new Map(co.map((r: Record<string, unknown>) => [r.name as string, r.category as string])));
  };

  // Foreslått kategori for en ny grocery_items-rad — et tidligere brukervalg
  // for akkurat dette varenavnet (case-insensitivt) vinner alltid over
  // nøkkelord-heuristikken, se grocery-category-migration.sql.
  const resolveCategory = (name: string): string | null =>
    categoryOverrides.get(name.trim().toLowerCase()) ?? guessCategory(name);

  // Delt feilvarsling for alle grocery_items/staple_items-mutasjoner under —
  // uten dette svelges en avvist databaseoperasjon (RLS, skjema-avvik,
  // constraint-brudd, ...) helt stille: knappen "virker", men ingenting
  // skjer og ingen får vite hvorfor (se andre-varer-bug-en dette rettet).
  // Returnerer true hvis det var en feil, slik at kalleren kan velge å
  // avbryte videre steg (f.eks. la være å kalle load()) uten å måtte
  // duplisere selve varslingen.
  const reportDbError = (action: string, error: { message: string } | null): boolean => {
    if (!error) return false;
    notify(`${action} feilet: ${error.message}`);
    return true;
  };

  useEffect(() => {
    (async () => { await load(); setLoading(false); })();

    const channel = supabase
      .channel('matplan_realtime')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'recipes' },       () => { load(); })
      .on('postgres_changes', { event: '*', schema: 'public', table: 'meal_plan' },     () => { load(); })
      .on('postgres_changes', { event: '*', schema: 'public', table: 'staple_items' },  () => { load(); })
      .on('postgres_changes', { event: '*', schema: 'public', table: 'grocery_items' }, () => { load(); })
      .on('postgres_changes', { event: '*', schema: 'public', table: 'grocery_category_overrides' }, () => { load(); })
      .subscribe();

    return () => { supabase.removeChannel(channel); };
  }, []);

  // ── Oppskrifter ────────────────────────────────────────────────────────────

  // recipes.sections sendes bare med når den faktisk brukes (eller skal
  // tømmes), så vanlige oppskrifter kan lagres som før selv om
  // scripts/2026-12-12_recipe_sections.sql ikke er kjørt ennå.
  const reportRecipeError = (action: string, error: { code?: string; message: string } | null): boolean => {
    if (isMissingSectionsColumn(error)) {
      notify(`${action} feilet: seksjoner krever at scripts/2026-12-12_recipe_sections.sql er kjørt i Supabase`);
      return true;
    }
    return reportDbError(action, error);
  };

  const addRecipe = async (r: Omit<Recipe, 'id'>) => {
    const { error } = await supabase.from('recipes').insert({
      name: r.name, ingredients: r.ingredients, cook_time_minutes: r.cookTimeMinutes,
      instructions: r.instructions, tags: r.tags, source: r.source,
      ...(r.sections.length ? { sections: r.sections } : {}),
    });
    if (reportRecipeError('Lagring av oppskrift', error)) return false;
    await load();
    return true;
  };

  const updateRecipe = async (id: string, patch: Partial<Omit<Recipe, 'id'>>) => {
    const db: Record<string, unknown> = { updated_at: new Date().toISOString() };
    if ('name' in patch)            db.name              = patch.name;
    if ('ingredients' in patch)     db.ingredients        = patch.ingredients;
    if ('sections' in patch)        db.sections           = patch.sections;
    if ('cookTimeMinutes' in patch) db.cook_time_minutes  = patch.cookTimeMinutes;
    if ('instructions' in patch)    db.instructions       = patch.instructions;
    if ('tags' in patch)            db.tags               = patch.tags;
    if ('source' in patch)          db.source             = patch.source;
    const { error } = await supabase.from('recipes').update(db).eq('id', id);
    if (reportRecipeError('Lagring av oppskrift', error)) return false;
    await load();
    return true;
  };

  const removeRecipe = async (id: string) => {
    await supabase.from('recipes').delete().eq('id', id);
    await load();
  };

  const restoreRecipe = async (r: Recipe) => {
    await supabase.from('recipes').insert({
      id: r.id, name: r.name, ingredients: r.ingredients, cook_time_minutes: r.cookTimeMinutes,
      instructions: r.instructions, tags: r.tags, source: r.source,
      ...(r.sections.length ? { sections: r.sections } : {}),
    });
    await load();
  };

  // ── Ukeplan ────────────────────────────────────────────────────────────────

  // Ber serveren speile middagen på `date` til den delte Google-kalenderen
  // (alltid kl. 20:00–21:00 Oslo-tid). Klienten
  // sender bare datoen — serveren leser selve meal_plan-raden og avgjør om
  // hendelsen skal opprettes/oppdateres eller fjernes, så samtidige endringer
  // på samme dato ikke kan overskrive hverandre. Kalles ETTER at meal_plan er
  // skrevet. Feiler synken, får brukeren beskjed (middagen er likevel lagret);
  // keepalive lar kallet fullføre selv om man bytter side med en gang.
  const syncDinnerCalendar = async (date: string) => {
    try {
      const { data: { session } } = await supabase.auth.getSession();
      if (!session) { notify('Middagen er lagret, men kalenderen ble ikke oppdatert (ikke innlogget).'); return; }
      const resp = await fetch('/api/middag-kalender', {
        method: 'POST',
        keepalive: true,
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${session.access_token}`,
        },
        body: JSON.stringify({ date }),
      });
      if (!resp.ok) {
        console.error('Middag-kalender: serveren avviste synken', resp.status, await resp.text());
        notify('Middagen er lagret, men kunne ikke legges i Google-kalenderen.');
      }
    } catch (err) {
      console.warn('Klarte ikke synke middag til Google-kalenderen', err);
      notify('Middagen er lagret, men kunne ikke legges i Google-kalenderen.');
    }
  };

  const setMealPlan = async (date: string, recipeId: string) => {
    await supabase.from('meal_plan').upsert({ date, recipe_id: recipeId }, { onConflict: 'date' });
    await load();
    void syncDinnerCalendar(date);
  };

  const clearMealPlan = async (date: string) => {
    await supabase.from('meal_plan').delete().eq('date', date);
    await load();
    void syncDinnerCalendar(date);
  };

  // Legger inn (dato, oppskrift)-par — kun ledige dager, aldri overskriving
  // (INSERT, ikke upsert: meal_plan.date er unik, så en annen enhet som rakk
  // det først gir 23505 i stedet for at noe skrives over). Én insert for alle
  // radene, så alt eller ingenting. Handlelisterader bygges fra de RETURNERTE
  // radene (ikke fra mealPlan-closure, som er gammel rett etter insert) og kun
  // for dager i inneværende handleuke — dager i neste uke får dem først da,
  // samme regel som Ukeplan. Rører ikke setMealPlan.
  const addMealEntries = async (entries: { date: string; recipeId: string }[]): Promise<AddMealDaysResult> => {
    const dates = entries.map(e => e.date);
    if (entries.length === 0 || new Set(dates).size !== dates.length) return { ok: false, reason: 'error' };
    if (entries.some(e => !recipes.some(r => r.id === e.recipeId))) return { ok: false, reason: 'error' };
    if (anyTaken(mealPlan, dates)) { await load(); return { ok: false, reason: 'taken' }; }

    const { data, error } = await supabase.from('meal_plan')
      .insert(entries.map(e => ({ date: e.date, recipe_id: e.recipeId })))
      .select();
    if (error) {
      if (error.code === '23505') { await load(); return { ok: false, reason: 'taken' }; }
      reportDbError('Å legge til middagen', error);
      return { ok: false, reason: 'error' };
    }

    const inserted = (data ?? []).map(mealPlanFromRow);
    const thisWeek = new Set(datesInHandleuke(dates, handleukeStart()));
    const rows = inserted
      .filter(mp => thisWeek.has(mp.date))
      .flatMap(mp => {
        const recipe = recipes.find(r => r.id === mp.recipeId);
        return recipe ? mealRowsFor(mp, recipe, resolveCategory) : [];
      });
    if (rows.length) {
      const { error: groceryError } = await supabase.from('grocery_items')
        .upsert(rows, { onConflict: 'meal_plan_id,name', ignoreDuplicates: true });
      // Middagen er lagret uansett — handlelisten rettes opp av syncGroceryList neste gang den kjører.
      reportDbError('Å legge middagen til handlelisten', groceryError);
    }
    await load();
    // Sekvensielt, for å være snill mot Google-kvoten (samme hensyn som rollover-cron).
    void (async () => { for (const d of [...dates].sort()) await syncDinnerCalendar(d); })();
    return { ok: true };
  };

  // Samme oppskrift på `days` påfølgende dager fra `date` (Gangskjerm).
  const addMealDays = (date: string, recipeId: string, days: number): Promise<AddMealDaysResult> =>
    addMealEntries(mealDates(date, days).map(d => ({ date: d, recipeId })));

  // ── Basisvarer ─────────────────────────────────────────────────────────────

  const addStaple = async (s: Omit<StapleItem, 'id'>) => {
    await supabase.from('staple_items').insert({
      name: s.name, amount: s.amount, unit: s.unit, interval_weeks: s.intervalWeeks,
      last_bought_at: s.lastBoughtAt, postponed_until: s.postponedUntil,
    });
    await load();
  };

  const updateStaple = async (id: string, patch: Partial<Omit<StapleItem, 'id'>>) => {
    const db: Record<string, unknown> = {};
    if ('name' in patch)           db.name             = patch.name;
    if ('amount' in patch)         db.amount           = patch.amount;
    if ('unit' in patch)           db.unit             = patch.unit;
    if ('intervalWeeks' in patch)  db.interval_weeks   = patch.intervalWeeks;
    if ('lastBoughtAt' in patch)   db.last_bought_at   = patch.lastBoughtAt;
    if ('postponedUntil' in patch) db.postponed_until  = patch.postponedUntil;
    await supabase.from('staple_items').update(db).eq('id', id);
    await load();
  };

  const removeStaple = async (id: string) => {
    await supabase.from('staple_items').delete().eq('id', id);
    await load();
  };

  const restoreStaple = async (s: StapleItem) => {
    await supabase.from('staple_items').insert({
      id: s.id, name: s.name, amount: s.amount, unit: s.unit, interval_weeks: s.intervalWeeks,
      last_bought_at: s.lastBoughtAt, postponed_until: s.postponedUntil,
    });
    await load();
  };

  // ── Handleliste ────────────────────────────────────────────────────────────

  // Legger til rader for det som mangler — planlagte middager denne
  // handleuken (lørdag–fredag, se handleukeStart) og forfalte basisvarer.
  // Hva som "mangler" avgjøres av databasen (upsert + onConflict), ikke av
  // groceryItems-øyeblikksbildet her — to samtidige kjøringer (to enheter,
  // eller komponenten som monter på nytt ved sidebytte) kan derfor ikke
  // lenger produsere duplikater. Se scripts/grocery-dedupe-migration.sql for
  // de unike indeksene dette forutsetter (grocery_items_meal_name_uidx /
  // grocery_items_staple_uidx).
  const syncGroceryList = async () => {
    const today = todayKey();
    const days = new Set(weekDates(handleukeStart()));

    const plannedThisWeek = mealPlan.filter(mp => days.has(mp.date));
    const mealRows: Record<string, unknown>[] = [];
    for (const mp of plannedThisWeek) {
      const recipe = recipes.find(r => r.id === mp.recipeId);
      if (!recipe) continue;
      mealRows.push(...mealRowsFor(mp, recipe, resolveCategory));
    }
    // En rad som allerede finnes for (meal_plan_id, navn) hoppes bare over —
    // rører aldri en eksisterende rads avhuking.
    if (mealRows.length) {
      const { error } = await supabase.from('grocery_items')
        .upsert(mealRows, { onConflict: 'meal_plan_id,name', ignoreDuplicates: true });
      reportDbError('Synk av middagsvarer', error);
    }

    const stapleRows: Record<string, unknown>[] = [];
    for (const s of stapleItems) {
      if (!isStapleDue(s, today)) continue;
      stapleRows.push(stapleRowFor(s, resolveCategory));
    }
    // Én rad per basisvare, for alltid — når den forfaller på nytt etter å ha
    // vært kjøpt, gjenbrukes samme rad (flippes til done:false, navn/mengde/
    // enhet friskes opp) i stedet for at det hoper seg opp en ny rad hver gang.
    if (stapleRows.length) {
      const { error } = await supabase.from('grocery_items')
        .upsert(stapleRows, { onConflict: 'staple_item_id' });
      reportDbError('Synk av basisvarer', error);
    }

    await load();
  };

  // Legger til handlelisterader for ÉN bestemt middag med det samme, uansett
  // om middagens dato faller i inneværende handleuke (se handleukeStart) —
  // brukt av «Legg til nå»-knappen i UkeplanTab for middager planlagt i en
  // fremtidig uke. Idempotent på samme måte som syncGroceryList (samme unike
  // indekser, se grocery-dedupe-migration.sql), og trygt om syncGroceryList
  // senere også genererer de samme radene når ukens faktiske vindu kommer —
  // upsert med ignoreDuplicates hopper da bare over det som allerede finnes.
  const addMealToGroceryListNow = async (mealPlanId: string) => {
    const mp = mealPlan.find(m => m.id === mealPlanId);
    if (!mp) return;
    const recipe = recipes.find(r => r.id === mp.recipeId);
    if (!recipe) return;
    const rows = mealRowsFor(mp, recipe, resolveCategory);
    if (!rows.length) return;
    const { error } = await supabase.from('grocery_items')
      .upsert(rows, { onConflict: 'meal_plan_id,name', ignoreDuplicates: true });
    if (reportDbError('Å legge middagen til handlelisten', error)) return;
    await load();
  };

  // Legger til handlelisterad for ÉN bestemt basisvare med det samme, uansett
  // om den er forfalt (se isStapleDue) — brukt av «🛒+ neste uke» i
  // StapleManager. Samme upsert som syncGroceryList (onConflict staple_item_id,
  // UTEN ignoreDuplicates): en allerede avhuket rad flippes tilbake til
  // done: false, siden formålet er å faktisk få varen på listen igjen. Rører
  // aldri last_bought_at — den settes først når raden hukes av.
  const addStapleToGroceryListNow = async (stapleId: string) => {
    const s = stapleItems.find(x => x.id === stapleId);
    if (!s) return false;
    const { error } = await supabase.from('grocery_items')
      .upsert(stapleRowFor(s, resolveCategory), { onConflict: 'staple_item_id' });
    if (reportDbError('Å legge basisvaren til handlelisten', error)) return false;
    await load();
    return true;
  };

  // Nye rader settes inn i én upsert med felles basis_batch_id. Gjenbrukte
  // (avhukede) rader — én rad per basisvare, se grocery_items_staple_uidx —
  // oppdateres i stedet KUN på avkrysning + batch-felt (reactivationPatch),
  // slik at angring kan sette dem nøyaktig tilbake. ignoreDuplicates: dukker
  // det opp en rad for basisvaren fra den andre enheten i mellomtiden, røres
  // den ikke (og får ingen batch-id, så angring kan aldri slette den).
  // Mangler kolonnene (migreringen ikke kjørt) gjøres det samme uten dem:
  // varene legges til som før, bare uten angremulighet.
  const addBasisBatch = async (plan: BasisPlan): Promise<AddBasisBatchResult | null> => {
    if (!plan.toAdd.length) return { added: 0, batchId: null };
    const batchId = newBatchId();

    const run = async (withBatch: boolean) => {
      const { insertRows, updates } = buildBatchWrites(plan, withBatch ? batchId : null, resolveCategory);
      let added = 0;
      if (insertRows.length) {
        const { data, error } = await supabase.from('grocery_items')
          .upsert(insertRows, { onConflict: 'staple_item_id', ignoreDuplicates: true }).select('id');
        if (error) return { added, error };
        added += data?.length ?? 0;
      }
      for (const u of updates) {
        const { data, error } = await supabase.from('grocery_items')
          .update(u.patch).eq('id', u.id).eq('done', true).select('id');
        if (error) return { added, error };
        added += data?.length ?? 0;
      }
      return { added, error: null };
    };

    let res = await run(true);
    let usedBatchId: string | null = batchId;
    if (isMissingBasisColumn(res.error)) {
      usedBatchId = null;
      res = await run(false);
    }
    if (reportDbError('Å legge basisvarene til handlelisten', res.error)) { await load(); return null; }
    await load();
    return { added: res.added, batchId: usedBatchId };
  };

  // Henter radene fra databasen i stedet for å stole på groceryItems — den
  // andre enheten kan ha krysset av noe siden sist. Slettingen filtrerer i
  // tillegg på done = false og basis_batch_id i selve spørringen, så en rad
  // som krysses av i mellomtiden aldri slettes.
  const undoBasisBatch = async (batchId: string): Promise<UndoBasisBatchResult | null> => {
    const { data, error } = await supabase.from('grocery_items').select('*').eq('basis_batch_id', batchId);
    if (reportDbError('Angring', error) || !data) return null;
    const plan = planUndo(data.map(groceryFromRow), batchId);
    let removed = 0;
    if (plan.deleteIds.length) {
      const { data: deleted, error: delError } = await supabase.from('grocery_items').delete()
        .in('id', plan.deleteIds).eq('basis_batch_id', batchId).eq('done', false).select('id');
      if (!reportDbError('Angring', delError)) removed += deleted?.length ?? 0;
    }
    for (const r of plan.restore) {
      const { data: restored, error: upError } = await supabase.from('grocery_items')
        .update(restorePatch(r))
        .eq('id', r.id).eq('basis_batch_id', batchId).eq('done', false).select('id');
      if (!reportDbError('Angring', upError)) removed += restored?.length ?? 0;
    }
    await load();
    return { removed, kept: plan.keptIds.length };
  };

  const addGroceryItem = async ({ name, amount }: { name: string; amount: number | null }) => {
    const { error } = await supabase.from('grocery_items').insert({
      name, amount, unit: null, meal_plan_id: null, staple_item_id: null, category: resolveCategory(name),
    });
    // Varsles her, som de andre mutasjonene, MEN kastes også videre — se
    // HandlelisteCard.tsx sin submitNewItem, som fanger den kun for å legge
    // varenavnet tilbake i feltet (ikke for en egen varsling — det ville gitt
    // dobbel snackbar).
    if (reportDbError(`Å legge til «${name}»`, error)) throw error;
    await load();
  };

  // En basisvarerad som får endret mengde etter «Legg til basisvarer» kobles
  // fra innsettingen (basis_batch_id = null), så angring aldri fjerner en
  // vare noen har gjort noe med. Bare når raden faktisk har en batch-id —
  // da vet vi også at kolonnen finnes.
  const setGroceryAmount = async (id: string, amount: number) => {
    const item = groceryItems.find(g => g.id === id);
    const patch: Record<string, unknown> = item?.basisBatchId
      ? { amount, basis_batch_id: null, basis_prev_done_at: null }
      : { amount };
    const { error } = await supabase.from('grocery_items').update(patch).eq('id', id);
    if (reportDbError('Endring av mengde', error)) return;
    await load();
  };

  // Overstyrer kategorien på ALLE rader med samme varenavn (case-insensitivt)
  // med det samme — ikke bare raden brukeren trykket på — og husker valget i
  // grocery_category_overrides, slik at fremtidige rader med samme navn
  // foreslås riktig automatisk (se resolveCategory()). Retter man «Melk» i
  // Handlemodus skal ALLE synlige Melk-rader (f.eks. fra to ulike middager
  // samme uke) rette seg umiddelbart, ikke bare den ene gruppen brukeren
  // tilfeldigvis trykket på. `.ilike()` uten wildcard-tegn er en eksakt,
  // case-insensitiv match — ingen «Melk»-rad kan smette forbi WHERE-en fordi
  // stor/liten bokstav ikke stemte.
  const setGroceryCategory = async (id: string, category: string) => {
    const item = groceryItems.find(g => g.id === id);
    if (!item) return;
    const name = item.name.trim();
    const { error: itemsError } = await supabase.from('grocery_items').update({ category }).ilike('name', name);
    if (reportDbError('Endring av kategori', itemsError)) return;
    const { error: overrideError } = await supabase.from('grocery_category_overrides')
      .upsert({ name: name.toLowerCase(), category }, { onConflict: 'name' });
    // Kategorien på selve raden(e) er allerede satt over — melder fra om
    // dette andre steget feiler, men avbryter ikke load(), siden det første
    // steget uansett skal reflekteres i UI.
    reportDbError('Lagring av kategorivalg', overrideError);
    await load();
  };

  const toggleGroceryItem = async (id: string) => {
    const item = groceryItems.find(g => g.id === id);
    if (!item) return;
    const done = !item.done;
    const { error } = await supabase.from('grocery_items')
      .update({ done, done_at: done ? new Date().toISOString() : null })
      .eq('id', id);
    if (reportDbError('Avhuking', error)) return;
    if (done && item.stapleItemId) {
      const { error: stapleError } = await supabase.from('staple_items')
        .update({ last_bought_at: todayKey(), postponed_until: null })
        .eq('id', item.stapleItemId);
      reportDbError('Oppdatering av basisvare', stapleError);
    }
    await load();
  };

  const restoreGroceryItems = async (snapshots: GroceryUndoSnapshot[]) => {
    for (const snap of snapshots) {
      const { error } = await supabase.from('grocery_items')
        .update({ done: snap.done, done_at: snap.doneAt })
        .eq('id', snap.id);
      if (reportDbError('Angring', error)) continue;
      if (snap.stapleItemId && snap.stapleBefore) {
        const { error: stapleError } = await supabase.from('staple_items')
          .update({ last_bought_at: snap.stapleBefore.lastBoughtAt, postponed_until: snap.stapleBefore.postponedUntil })
          .eq('id', snap.stapleItemId);
        reportDbError('Oppdatering av basisvare', stapleError);
      }
    }
    await load();
  };

  const removeGroceryItem = async (id: string) => {
    const { error } = await supabase.from('grocery_items').delete().eq('id', id);
    if (reportDbError('Sletting', error)) return;
    await load();
  };

  return (
    <MatplanContext.Provider value={{
      recipes, mealPlan, stapleItems, groceryItems, loading,
      addRecipe, updateRecipe, removeRecipe, restoreRecipe,
      setMealPlan, clearMealPlan, addMealDays, addMealEntries,
      addStaple, updateStaple, removeStaple, restoreStaple,
      syncGroceryList, addMealToGroceryListNow, addStapleToGroceryListNow, addBasisBatch, undoBasisBatch, addGroceryItem, setGroceryAmount, setGroceryCategory, toggleGroceryItem, restoreGroceryItems, removeGroceryItem,
    }}>
      {children}
    </MatplanContext.Provider>
  );
}

export const useMatplan = () => useContext(MatplanContext);
