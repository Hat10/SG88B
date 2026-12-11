import type { Ingredient, Recipe, RecipeSection } from '../contexts/MatplanContext';

// Seksjoner i oppskrifter (f.eks. «Bolognese», «Ostesaus», «Montering»).
// Se RecipeSection i MatplanContext.tsx for datamodellen: ingrediensene ligger
// i én flat liste og peker på seksjonen sin via sectionId; uten (gyldig)
// sectionId hører de til hoveddelen, som ikke har overskrift og alltid kommer
// først — sammen med recipes.instructions.

type SectionedRecipe = Pick<Recipe, 'ingredients' | 'instructions'> & { sections?: RecipeSection[] };

export interface RecipeGroup {
  /** null ⇒ hoveddelen. */
  id: string | null;
  /** null ⇒ hoveddelen (vises uten overskrift). */
  title: string | null;
  ingredients: Ingredient[];
  instructions: string | null;
}

const blank = (s: string | null | undefined) => !s || s.trim() === '';

/**
 * Deler oppskriften i grupper i visningsrekkefølge: hoveddelen først (kun med
 * hvis den har ingredienser eller fremgangsmåte — eller hvis oppskriften ikke
 * har seksjoner i det hele tatt), deretter hver seksjon i lagret rekkefølge.
 * Ingredienser som peker på en seksjon som ikke finnes havner i hoveddelen,
 * så ingenting forsvinner. Rekkefølgen innad i hver gruppe følger
 * ingredients-arrayen.
 */
export function groupRecipe(recipe: SectionedRecipe): RecipeGroup[] {
  const sections = recipe.sections ?? [];
  const ids = new Set(sections.map(s => s.id));
  const ingredients = recipe.ingredients ?? [];
  const main: RecipeGroup = {
    id: null, title: null,
    ingredients: ingredients.filter(i => !i.sectionId || !ids.has(i.sectionId)),
    instructions: recipe.instructions ?? null,
  };
  const rest: RecipeGroup[] = sections.map(s => ({
    id: s.id, title: s.title, instructions: s.instructions ?? null,
    ingredients: ingredients.filter(i => i.sectionId === s.id),
  }));
  const keepMain = sections.length === 0 || main.ingredients.length > 0 || !blank(main.instructions);
  return keepMain ? [main, ...rest] : rest;
}

/** Har oppskriften noen fremgangsmåte i det hele tatt (hoveddel eller seksjon)? */
export function hasAnyInstructions(recipe: Partial<SectionedRecipe>): boolean {
  if (!blank(recipe.instructions)) return true;
  return Array.isArray(recipe.sections) && recipe.sections.some(s => !blank(s?.instructions));
}

// ── Skjema (RecipeForm) ─────────────────────────────────────────────────────
//
// I skjemaet er ingredienser og seksjonsoverskrifter linjer i ÉN sorterbar
// liste: en ingrediens hører til nærmeste overskrift over seg, og linjer før
// første overskrift er hoveddelen. Flytting mellom seksjoner er da bare å dra
// linjen forbi en overskrift.

export type FormRow<I extends Ingredient> =
  | { kind: 'ingredient'; ing: I }
  | { kind: 'section'; section: RecipeSection };

/** Lagret oppskrift → skjemalinjer: hoveddelen først, så hver overskrift med sine ingredienser. */
export function toFormRows<I extends Ingredient>(ingredients: I[], sections: RecipeSection[]): FormRow<I>[] {
  const ids = new Set(sections.map(s => s.id));
  const rows: FormRow<I>[] = ingredients
    .filter(i => !i.sectionId || !ids.has(i.sectionId))
    .map(ing => ({ kind: 'ingredient', ing }));
  for (const section of sections) {
    rows.push({ kind: 'section', section });
    for (const ing of ingredients) if (ing.sectionId === section.id) rows.push({ kind: 'ingredient', ing });
  }
  return rows;
}

/**
 * Skjemalinjer → det som lagres. Hver ingrediens får sectionId fra nærmeste
 * overskrift over seg (feltet fjernes helt for hoveddelen). Seksjoner uten
 * navn, ingredienser og fremgangsmåte droppes; uten navn men med innhold får
 * de «Seksjon N» så de ikke vises som en tom overskrift.
 */
export function fromFormRows<I extends Ingredient>(rows: FormRow<I>[]): { ingredients: I[]; sections: RecipeSection[] } {
  const ingredients: I[] = [];
  const sections: RecipeSection[] = [];
  const counts = new Map<string, number>();
  let current: string | null = null;
  for (const row of rows) {
    if (row.kind === 'section') {
      current = row.section.id;
      counts.set(current, 0);
      sections.push(row.section);
      continue;
    }
    const { sectionId: _old, ...rest } = row.ing; // eslint-disable-line @typescript-eslint/no-unused-vars
    if (current) {
      ingredients.push({ ...rest, sectionId: current } as I);
      if (row.ing.name.trim()) counts.set(current, (counts.get(current) ?? 0) + 1);
    } else {
      ingredients.push(rest as I);
    }
  }
  const kept = sections.filter(s => !blank(s.title) || !blank(s.instructions) || (counts.get(s.id) ?? 0) > 0);
  const keptIds = new Set(kept.map(s => s.id));
  return {
    // En droppet (helt tom) seksjon har bare tomme ingredienslinjer, som
    // uansett filtreres bort ved lagring — men fjern pekeren for sikkerhets skyld.
    ingredients: ingredients.map(i => {
      if (!i.sectionId || keptIds.has(i.sectionId)) return i;
      const { sectionId: _gone, ...rest } = i; // eslint-disable-line @typescript-eslint/no-unused-vars
      return rest as I;
    }),
    sections: kept.map((s, n) => ({
      id: s.id,
      title: s.title.trim() || `Seksjon ${n + 1}`,
      instructions: blank(s.instructions) ? null : s.instructions!.trim(),
    })),
  };
}

/** Ny, unik seksjons-id (lagres i databasen, så den må være stabil og unik — ikke en teller). */
export function newSectionId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  return `s-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}
