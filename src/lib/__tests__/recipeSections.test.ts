import { describe, it, expect } from 'vitest';
import { fromFormRows, groupRecipe, hasAnyInstructions, toFormRows, type FormRow } from '../recipeSections';
import type { Ingredient, RecipeSection } from '../../contexts/MatplanContext';

const ing = (name: string, sectionId?: string): Ingredient =>
  sectionId ? { name, amount: null, unit: null, sectionId } : { name, amount: null, unit: null };
const sec = (id: string, title: string, instructions: string | null = null): RecipeSection => ({ id, title, instructions });

describe('groupRecipe', () => {
  it('uten seksjoner: én hoveddel, også når den er tom', () => {
    expect(groupRecipe({ ingredients: [ing('ris')], instructions: 'Kok.', sections: [] })).toEqual([
      { id: null, title: null, ingredients: [ing('ris')], instructions: 'Kok.' },
    ]);
    expect(groupRecipe({ ingredients: [], instructions: null })).toHaveLength(1);
  });

  it('lasagne: tom hoveddel utelates, seksjonene i lagret rekkefølge', () => {
    const groups = groupRecipe({
      ingredients: [ing('smør', 'ost'), ing('kjøttdeig', 'bol'), ing('melk', 'ost'), ing('plater', 'mon')],
      instructions: null,
      sections: [sec('bol', 'Bolognese', 'Brun.'), sec('ost', 'Ostesaus'), sec('mon', 'Montering')],
    });
    expect(groups.map(g => g.title)).toEqual(['Bolognese', 'Ostesaus', 'Montering']);
    expect(groups[1].ingredients.map(i => i.name)).toEqual(['smør', 'melk']);
    expect(groups[0].instructions).toBe('Brun.');
  });

  it('taco + guacamole: hoveddel uten overskrift først', () => {
    const groups = groupRecipe({
      ingredients: [ing('lomper'), ing('avokado', 'g')], instructions: 'Stek.', sections: [sec('g', 'Guacamole')],
    });
    expect(groups.map(g => g.title)).toEqual([null, 'Guacamole']);
  });

  it('ingrediens som peker på en ukjent seksjon havner i hoveddelen', () => {
    const groups = groupRecipe({ ingredients: [ing('salt', 'borte')], instructions: null, sections: [sec('a', 'A')] });
    expect(groups[0]).toMatchObject({ id: null, ingredients: [ing('salt', 'borte')] });
  });
});

describe('hasAnyInstructions', () => {
  it('hoveddel eller en seksjon', () => {
    expect(hasAnyInstructions({ instructions: 'x' })).toBe(true);
    expect(hasAnyInstructions({ instructions: ' ', sections: [sec('a', 'A', 'y')] })).toBe(true);
    expect(hasAnyInstructions({ instructions: null, sections: [sec('a', 'A', '  ')] })).toBe(false);
    expect(hasAnyInstructions({})).toBe(false);
  });
});

describe('toFormRows / fromFormRows', () => {
  it('rundtur bevarer innhold og rekkefølge', () => {
    const ingredients = [ing('lomper'), ing('avokado', 'g'), ing('lime', 'g')];
    const sections = [sec('g', 'Guacamole', 'Mos.')];
    const rows = toFormRows(ingredients, sections);
    expect(rows.map(r => r.kind === 'section' ? `#${r.section.title}` : r.ing.name)).toEqual(['lomper', '#Guacamole', 'avokado', 'lime']);
    expect(fromFormRows(rows)).toEqual({ ingredients, sections });
  });

  it('flytting forbi en overskrift bytter seksjon; hoveddelen får ingen sectionId', () => {
    const rows: FormRow<Ingredient>[] = [
      { kind: 'section', section: sec('a', 'A') },
      { kind: 'ingredient', ing: ing('smør', 'b') },
      { kind: 'section', section: sec('b', 'B') },
    ];
    expect(fromFormRows(rows).ingredients).toEqual([ing('smør', 'a')]);
    const main = fromFormRows([{ kind: 'ingredient', ing: ing('salt', 'a') }]);
    expect(main.ingredients[0]).not.toHaveProperty('sectionId');
  });

  it('helt tomme seksjoner droppes; uten navn men med innhold får «Seksjon N»', () => {
    const { sections, ingredients } = fromFormRows<Ingredient>([
      { kind: 'section', section: sec('tom', ' ') },
      { kind: 'ingredient', ing: ing('') },
      { kind: 'section', section: sec('x', '', ' Rør. ') },
    ]);
    expect(sections).toEqual([sec('x', 'Seksjon 1', 'Rør.')]);
    expect(ingredients[0]).not.toHaveProperty('sectionId');
  });
});
