import { useState, useEffect, useRef, type KeyboardEvent } from 'react';
import { useMatplan, type Recipe, type Ingredient, type RecipeSection } from '../../contexts/MatplanContext';
import { useConfirm } from '../../contexts/ConfirmContext';
import { tagSuggestions, applyTagSuggestion } from '../../lib/middagVelger';
import { formatIngredientAmount } from '../../lib/dagensMiddag';
import { fromFormRows, newSectionId, toFormRows, type FormRow } from '../../lib/recipeSections';
import SortableList from '../../SortableList';
import UnitSelect from './UnitSelect';

// Skjema for ny/redigert oppskrift — flyttet ut av OppskrifterTab.tsx da
// skjemaet gikk fra alltid synlig til å åpnes ved «+ Ny» / «Rediger».

// Ingredienser lagres som en JSON-array (recipes.ingredients) — rekkefølgen i
// arrayen ER rekkefølgen, så omsortering er bare å endre rekkefølgen i
// draften; den lagres med «Lagre endring» som alt annet i skjemaet.
//
// Seksjoner (lib/recipeSections.ts): seksjonsoverskriftene er egne linjer i
// den samme sorterbare listen som ingrediensene. En ingrediens hører til
// nærmeste overskrift over seg; linjer før første overskrift er hoveddelen
// (uten overskrift). Uten overskrifter er skjemaet nøyaktig som før.
//
// _key er en stabil, rent lokal id per linje (strippes før lagring). Den
// trengs av dra-og-slipp, og som React-key så IngredientRow sin lokale
// amountText-state følger med linjen når den flyttes (key={index} ville latt
// teksten bli stående igjen på gammel plass).
type DraftIngredient = Ingredient & { _key: string };

let ingredientKeySeq = 0;
const withKey = (ing: Ingredient): DraftIngredient => ({ ...ing, _key: `ing-${++ingredientKeySeq}` });
const emptyIngredient = (): DraftIngredient => withKey({ name: '', amount: null, unit: null, amountRange: null });

// Tolker det som faktisk står i Mengde-feltet: en bindestrek ⇒ intervall
// (f.eks. "0,5-1" for salt i teskjeer, normalisert til "0.5-1"), ellers et
// vanlig tall. Delt mellom onChange og synk-effekten under så de to aldri
// kan tolke samme tekst ulikt.
function deriveAmount(text: string): Pick<Ingredient, 'amount' | 'amountRange'> {
  const normalized = text.trim().replace(/,/g, '.');
  if (normalized.includes('-')) return { amount: null, amountRange: normalized || null };
  const parsed = normalized ? Number(normalized) : null;
  return { amount: parsed != null && Number.isFinite(parsed) ? parsed : null, amountRange: null };
}

function IngredientRow({ ing, stapleNames, onChange, onRemove, onEnter, autoFocus, onAutoFocused }: {
  ing: Ingredient; stapleNames: Set<string>; onChange: (patch: Partial<Ingredient>) => void; onRemove: () => void;
  /** Satt bare for siste linje: Enter der lager en ny, tom linje. */
  onEnter?: () => void;
  /** Sett fokus i navnefeltet ved montering (ny linje via Enter / «+ Legg til»). */
  autoFocus?: boolean;
  onAutoFocused?: () => void;
}) {
  const nameRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (!autoFocus) return;
    nameRef.current?.focus();
    onAutoFocused?.();
  }, [autoFocus]); // eslint-disable-line react-hooks/exhaustive-deps

  const handleKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key !== 'Enter' || !onEnter || e.nativeEvent.isComposing) return;
    e.preventDefault();
    onEnter();
  };

  // Matcher navnet en basisvare (Dagligvarer → Basisvarer)? Da er det trolig
  // noe man vanligvis har hjemme — vis avkrysning for å ta den med likevel,
  // i stedet for å anta den skal på handlelisten som alle andre ingredienser.
  const isStaple = stapleNames.has(ing.name.trim().toLowerCase());

  // Egen tekst-representasjon av Mengde, atskilt fra ing.amount/amountRange.
  // En rent kontrollert input bundet direkte til den tolkede verdien gjør
  // det umulig å skrive desimaltall eller intervaller: skriver man "1" og
  // så ".", blir "1." tolket som tallet 1 med det samme, det etterrenderte
  // input-feltet viser "1" igjen, og punktumet man nettopp skrev forsvinner
  // før man rekker å skrive sifferet etter (samme problem for "0.5" foran
  // en bindestrek i et intervall). Ved å holde det man faktisk skriver i
  // egen state, og bare synkronisere tilbake fra ing når verdien der har
  // endret seg av en ANNEN grunn enn vår egen onChange (f.eks. bytte til en
  // annen oppskrift, eller «Avbryt»), unngår vi at mellomstadier blir
  // overskrevet mens man skriver.
  const [amountText, setAmountText] = useState(() => ing.amountRange ?? (ing.amount == null ? '' : String(ing.amount)));
  useEffect(() => {
    const derived = deriveAmount(amountText);
    if (derived.amount !== ing.amount || derived.amountRange !== (ing.amountRange ?? null)) {
      setAmountText(ing.amountRange ?? (ing.amount == null ? '' : String(ing.amount)));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ing.amount, ing.amountRange]);

  const handleAmountChange = (text: string) => {
    setAmountText(text);
    onChange(deriveAmount(text));
  };

  return (
    <div style={{ marginBottom: 6 }}>
      <div style={{ display: 'flex', gap: 6 }}>
        <input ref={nameRef} className="input" placeholder="Ingrediens" value={ing.name}
          onChange={e => onChange({ name: e.target.value })} onKeyDown={handleKeyDown}
          enterKeyHint={onEnter ? 'next' : undefined} style={{ flex: 3, minWidth: 0 }} />
        <input className="input" placeholder="Mengde, f.eks. 0,5-1" inputMode="text" value={amountText}
          onChange={e => handleAmountChange(e.target.value)} onKeyDown={handleKeyDown}
          enterKeyHint={onEnter ? 'next' : undefined}
          style={{ flex: 1, fontVariantNumeric: 'tabular-nums' }} />
        <UnitSelect value={ing.unit ?? ''} onChange={unit => onChange({ unit: unit || null })} style={{ flex: 1 }} />
        <button onClick={onRemove} aria-label="Fjern ingrediens" style={{
          background: 'transparent', border: '1px solid var(--line)', borderRadius: 6,
          cursor: 'pointer', fontSize: 15, color: 'var(--ink-4)', flexShrink: 0,
          minWidth: 36, minHeight: 36, display: 'grid', placeItems: 'center',
        }}>×</button>
      </div>
      {isStaple && (
        <label style={{ display: 'flex', alignItems: 'center', gap: 6, marginTop: 4, fontSize: 12, color: 'var(--ink-4)', cursor: 'pointer' }}>
          <input type="checkbox" checked={ing.onGroceryList === true}
            onChange={e => onChange({ onGroceryList: e.target.checked })} />
          Ta med på handleliste <span style={{ opacity: 0.6 }}>(basisvare — utelates som standard)</span>
        </label>
      )}
    </div>
  );
}

/** Kompakt, skrivebeskyttet linje i «Endre rekkefølge»-modus — gir plass til ▲▼ på smale skjermer. */
function IngredientSummary({ ing }: { ing: Ingredient }) {
  const amount = formatIngredientAmount(ing);
  return (
    <div style={{
      display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, minHeight: 36,
      padding: '0 4px', marginBottom: 6, fontSize: 13.5, color: ing.name.trim() ? 'var(--ink)' : 'var(--ink-4)',
    }}>
      <span style={{ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
        {ing.name.trim() || '(tom linje)'}
      </span>
      {amount && <span style={{ fontVariantNumeric: 'tabular-nums', color: 'var(--ink-3)', flexShrink: 0 }}>{amount}</span>}
    </div>
  );
}

// Seksjonsoverskrift: litt luft over (ikke for første linje) og kraftigere
// skrift, men ingen ramme rundt seksjonen — skal se ryddig ut, ikke tungt.
const sectionTitleStyle: React.CSSProperties = { fontSize: 14, fontWeight: 600, color: 'var(--ink)' };

function SectionHeaderRow({ section, first, onChange, onRemove, onEnter, autoFocus, onAutoFocused }: {
  section: RecipeSection; first: boolean;
  onChange: (title: string) => void; onRemove: () => void; onEnter: () => void;
  autoFocus?: boolean; onAutoFocused?: () => void;
}) {
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (!autoFocus) return;
    ref.current?.focus();
    onAutoFocused?.();
  }, [autoFocus]); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <div style={{ display: 'flex', gap: 6, marginTop: first ? 0 : 10, marginBottom: 6 }}>
      <input ref={ref} className="input" placeholder="Seksjon, f.eks. Ostesaus" value={section.title}
        aria-label="Navn på seksjon"
        onChange={e => onChange(e.target.value)}
        onKeyDown={e => {
          if (e.key !== 'Enter' || e.nativeEvent.isComposing) return;
          e.preventDefault();
          onEnter();
        }}
        enterKeyHint="next"
        style={{ flex: 1, minWidth: 0, ...sectionTitleStyle }} />
      <button onClick={onRemove} aria-label="Fjern seksjon" title="Fjern seksjon (ingrediensene blir liggende)" style={{
        background: 'transparent', border: '1px solid var(--line)', borderRadius: 6,
        cursor: 'pointer', fontSize: 15, color: 'var(--ink-4)', flexShrink: 0,
        minWidth: 36, minHeight: 36, display: 'grid', placeItems: 'center',
      }}>×</button>
    </div>
  );
}

function SectionSummary({ section, first }: { section: RecipeSection; first: boolean }) {
  return (
    <div style={{
      display: 'flex', alignItems: 'center', minHeight: 36, padding: '0 4px',
      marginTop: first ? 0 : 10, marginBottom: 6, ...sectionTitleStyle,
      color: section.title.trim() ? 'var(--ink)' : 'var(--ink-4)',
    }}>
      {section.title.trim() || '(seksjon uten navn)'}
    </div>
  );
}

type DraftRow = FormRow<DraftIngredient>;

const rowKey = (row: DraftRow) => row.kind === 'ingredient' ? row.ing._key : `sec-${row.section.id}`;
const ingredientRow = (ing: DraftIngredient): DraftRow => ({ kind: 'ingredient', ing });

interface Draft {
  name: string;
  rows: DraftRow[];
  cookTimeMinutes: string;
  /** Hoveddelens fremgangsmåte (hele, når det ikke finnes seksjoner). */
  instructions: string;
  tags: string;
}

const draftFromRecipe = (r: Recipe): Draft => {
  const rows = toFormRows(r.ingredients.map(withKey), r.sections);
  return {
    name: r.name,
    rows: rows.length ? rows : [ingredientRow(emptyIngredient())],
    cookTimeMinutes: r.cookTimeMinutes == null ? '' : String(r.cookTimeMinutes),
    instructions: r.instructions ?? '',
    tags: r.tags.join(', '),
  };
};

const emptyDraft = (): Draft => ({
  name: '', rows: [ingredientRow(emptyIngredient())], cookTimeMinutes: '', instructions: '', tags: '',
});

export default function RecipeForm({ recipe, allTags, onSaved, onCancel, onDelete }: {
  /** null ⇒ ny oppskrift. */
  recipe: Recipe | null;
  allTags: string[];
  onSaved: () => void;
  onCancel: () => void;
  /** Kun ved redigering. Slett ligger her i stedet for i listen, så den ikke trykkes ved et uhell. */
  onDelete?: () => void;
}) {
  const { stapleItems, addRecipe, updateRecipe } = useMatplan();
  const { confirm } = useConfirm();
  const [draft, setDraft] = useState<Draft>(() => recipe ? draftFromRecipe(recipe) : emptyDraft());
  const [saving, setSaving] = useState(false);
  const [tagsFocused, setTagsFocused] = useState(false);
  // «Endre rekkefølge»: ▲▼ per linje som alternativ til å dra i grepet.
  const [reordering, setReordering] = useState(false);
  // Nøkkel (rowKey) til en linje som skal få fokus — en nylig lagt til linje
  // når den monteres, eller en eksisterende (Enter i en seksjonsoverskrift).
  const [focusKey, setFocusKey] = useState<string | null>(null);

  // Bytter man oppskrift mens skjemaet er åpent, start på nytt fra den.
  useEffect(() => {
    setDraft(recipe ? draftFromRecipe(recipe) : emptyDraft());
    setReordering(false);
  }, [recipe?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const stapleNames = new Set(stapleItems.map(s => s.name.trim().toLowerCase()));
  const suggestions = tagsFocused ? tagSuggestions(draft.tags, allTags) : [];
  const sections = draft.rows.flatMap(r => r.kind === 'section' ? [r.section] : []);
  const firstSectionIndex = draft.rows.findIndex(r => r.kind === 'section');
  // Hoveddelen (uten overskrift) får eget fremgangsmåte-felt bare når den har
  // noe i seg — i en oppskrift som er delt helt opp i seksjoner (lasagne) ville
  // et ekstra, navnløst felt bare forvirre.
  const mainRows = firstSectionIndex < 0 ? draft.rows : draft.rows.slice(0, firstSectionIndex);
  const showMainInstructions = sections.length === 0 || draft.instructions.trim() !== ''
    || mainRows.some(r => r.kind === 'ingredient' && r.ing.name.trim() !== '');

  const patchIngredient = (i: number, patch: Partial<Ingredient>) => {
    setDraft(d => ({ ...d, rows: d.rows.map((r, idx) => idx === i && r.kind === 'ingredient' ? { ...r, ing: { ...r.ing, ...patch } } : r) }));
  };
  const patchSection = (id: string, patch: Partial<RecipeSection>) => {
    setDraft(d => ({ ...d, rows: d.rows.map(r => r.kind === 'section' && r.section.id === id ? { ...r, section: { ...r.section, ...patch } } : r) }));
  };
  const removeRow = (i: number) => {
    setDraft(d => ({ ...d, rows: d.rows.filter((_, idx) => idx !== i) }));
  };
  // Ny ingrediens havner alltid nederst (dvs. i siste seksjon), og får fokus.
  const addIngredient = () => {
    const next = emptyIngredient();
    setFocusKey(next._key);
    setDraft(d => ({ ...d, rows: [...d.rows, ingredientRow(next)] }));
  };
  // Ny seksjon nederst, med en tom ingredienslinje under seg. Unntak: første
  // seksjon i en oppskrift der ingenting er skrevet ennå legges øverst, så
  // den tomme startlinjen blir seksjonens første ingrediens i stedet for å
  // bli liggende som en navnløs hoveddel over den.
  const addSection = () => {
    const section: RecipeSection = { id: newSectionId(), title: '', instructions: null };
    const header: DraftRow = { kind: 'section', section };
    setFocusKey(rowKey(header));
    setDraft(d => {
      const untouched = !d.rows.some(r => r.kind === 'section' || r.ing.name.trim() !== '');
      if (untouched && d.rows.length > 0) return { ...d, rows: [header, ...d.rows] };
      return { ...d, rows: [...d.rows, header, ingredientRow(emptyIngredient())] };
    });
  };
  // Enter i en overskrift: videre til første ingrediens under den, eller lag en.
  const enterFromSection = (i: number) => {
    const next = draft.rows[i + 1];
    if (next?.kind === 'ingredient') { setFocusKey(rowKey(next)); return; }
    const ing = emptyIngredient();
    setFocusKey(ing._key);
    setDraft(d => ({ ...d, rows: [...d.rows.slice(0, i + 1), ingredientRow(ing), ...d.rows.slice(i + 1)] }));
  };
  // Fjerner bare overskriften — ingrediensene under blir liggende og havner i
  // seksjonen over (eller hoveddelen). Fremgangsmåten for seksjonen har ingen
  // naturlig plass å flytte til, så den slettes, etter bekreftelse hvis det
  // står noe der.
  const removeSection = async (i: number) => {
    const row = draft.rows[i];
    if (row?.kind !== 'section') return;
    if (row.section.instructions?.trim() && !await confirm({
      title: 'Fjerne seksjon?',
      message: `Fremgangsmåten for «${row.section.title.trim() || 'seksjonen'}» slettes. Ingrediensene blir liggende.`,
      confirmLabel: 'Fjern',
    })) return;
    setDraft(d => ({ ...d, rows: d.rows.filter(r => !(r.kind === 'section' && r.section.id === row.section.id)) }));
  };

  const submit = async () => {
    if (!draft.name.trim() || saving) return;
    setSaving(true);
    const built = fromFormRows(draft.rows);
    const payload = {
      name: draft.name.trim(),
      ingredients: built.ingredients.filter(i => i.name.trim()).map(i => {
        const name = i.name.trim();
        // Besluttes og lagres for godt her — ikke basisvare ⇒ alltid med
        // (uansett hva som måtte stå i draften); basisvare ⇒ kun med hvis
        // brukeren aktivt har krysset av (se IngredientRow).
        const onGroceryList = stapleNames.has(name.toLowerCase()) ? i.onGroceryList === true : true;
        const { _key, ...ing } = i; // eslint-disable-line @typescript-eslint/no-unused-vars
        return { ...ing, name, onGroceryList };
      }),
      cookTimeMinutes: draft.cookTimeMinutes.trim() ? Number(draft.cookTimeMinutes) : null,
      instructions: draft.instructions.trim() || null,
      tags: Array.from(new Set(draft.tags.split(',').map(t => t.trim()).filter(Boolean))),
    };
    try {
      // Ingen «source» i patchen ved redigering — feltet er borte fra skjemaet,
      // men en eksisterende oppskrift (f.eks. en fremtidig spoonacular-importert
      // en) skal ikke få kilden sin stille overskrevet til «egen» bare fordi den
      // redigeres. Nye, manuelt opprettede oppskrifter er alltid «egen».
      // sections sendes bare når den brukes eller skal tømmes — se updateRecipe.
      const ok = recipe
        ? await updateRecipe(recipe.id, {
            ...payload,
            ...(built.sections.length || recipe.sections.length ? { sections: built.sections } : {}),
          })
        : await addRecipe({ ...payload, sections: built.sections, source: 'egen' });
      if (ok) onSaved();
    } finally { setSaving(false); }
  };

  const lastIndex = draft.rows.length - 1;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
      <div>
        <div className="card-eyebrow" style={{ marginBottom: 4 }}>Navn</div>
        <input className="input" placeholder="F.eks. Kylling-tikka masala" value={draft.name}
          onChange={e => setDraft(d => ({ ...d, name: e.target.value }))} style={{ width: '100%' }} />
      </div>

      <div>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, marginBottom: 4 }}>
          <div className="card-eyebrow">Ingredienser</div>
          {(draft.rows.length > 1 || reordering) && (
            <button type="button" onClick={() => setReordering(r => !r)} className="btn ghost sm" aria-pressed={reordering}>
              {reordering ? '✓ Ferdig' : '↕ Endre rekkefølge'}
            </button>
          )}
        </div>
        <SortableList
          items={draft.rows}
          getId={rowKey}
          getLabel={row => row.kind === 'ingredient' ? row.ing.name : `seksjon ${row.section.title.trim()}`.trim()}
          noun="linje"
          stepMode={reordering}
          onReorder={rows => setDraft(d => ({ ...d, rows }))}
          renderItem={(row, i) => {
            if (row.kind === 'section') {
              return reordering
                ? <SectionSummary section={row.section} first={i === 0} />
                : <SectionHeaderRow section={row.section} first={i === 0}
                    onChange={title => patchSection(row.section.id, { title })}
                    onRemove={() => void removeSection(i)}
                    onEnter={() => enterFromSection(i)}
                    autoFocus={rowKey(row) === focusKey}
                    onAutoFocused={() => setFocusKey(null)} />;
            }
            return reordering
              ? <IngredientSummary ing={row.ing} />
              : <IngredientRow ing={row.ing} stapleNames={stapleNames}
                  onChange={patch => patchIngredient(i, patch)}
                  onRemove={() => removeRow(i)}
                  onEnter={i === lastIndex ? addIngredient : undefined}
                  autoFocus={row.ing._key === focusKey}
                  onAutoFocused={() => setFocusKey(null)} />;
          }}
        />
        {!reordering && (
          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginTop: 2 }}>
            <button onClick={addIngredient} className="btn ghost sm">+ Legg til ingrediens</button>
            <button onClick={addSection} className="btn ghost sm"
              title="Del oppskriften i deler, f.eks. «Ostesaus» og «Bolognese»">+ Seksjon</button>
          </div>
        )}
      </div>

      <div>
        <div className="card-eyebrow" style={{ marginBottom: 4 }}>Koketid <span style={{ opacity: 0.5 }}>(min)</span></div>
        <input className="input" placeholder="30" inputMode="numeric" value={draft.cookTimeMinutes}
          onChange={e => setDraft(d => ({ ...d, cookTimeMinutes: e.target.value.replace(/\D/g, '') }))}
          style={{ width: '100%', fontVariantNumeric: 'tabular-nums' }} />
      </div>

      <div>
        <div className="card-eyebrow" style={{ marginBottom: 4 }}>Tags <span style={{ opacity: 0.5 }}>(kommaseparert, f.eks. «prøvd»)</span></div>
        <input className="input" placeholder="prøvd, rask, vegetar" value={draft.tags}
          onChange={e => setDraft(d => ({ ...d, tags: e.target.value }))}
          onFocus={() => setTagsFocused(true)}
          // Forsinket så et trykk på et forslag rekker å registreres før listen forsvinner.
          onBlur={() => setTimeout(() => setTagsFocused(false), 150)}
          style={{ width: '100%' }} />
        {suggestions.length > 0 && (
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginTop: 6 }}>
            {suggestions.map(t => (
              <button key={t} className="btn sm" style={{ borderRadius: 999 }}
                onMouseDown={e => e.preventDefault()}
                onClick={() => setDraft(d => ({ ...d, tags: applyTagSuggestion(d.tags, t) }))}>
                + {t}
              </button>
            ))}
          </div>
        )}
      </div>

      <div>
        <div className="card-eyebrow" style={{ marginBottom: 4 }}>Fremgangsmåte <span style={{ opacity: 0.5 }}>(valgfri)</span></div>
        {showMainInstructions && (
          <>
            {sections.length > 0 && (
              <div style={{ fontSize: 12, color: 'var(--ink-4)', marginBottom: 4 }}>Uten seksjon</div>
            )}
            <textarea className="input" placeholder="Steg for steg…" value={draft.instructions}
              onChange={e => setDraft(d => ({ ...d, instructions: e.target.value }))}
              rows={sections.length > 0 ? 3 : 5}
              style={{ width: '100%', resize: 'vertical' }} />
          </>
        )}
        {sections.map((s, n) => (
          <div key={s.id} style={{ marginTop: n === 0 && !showMainInstructions ? 0 : 10 }}>
            <div style={{ ...sectionTitleStyle, fontSize: 13, marginBottom: 4, color: s.title.trim() ? 'var(--ink)' : 'var(--ink-4)' }}>
              {s.title.trim() || `Seksjon ${n + 1}`}
            </div>
            <textarea className="input" placeholder="Steg for steg…" value={s.instructions ?? ''}
              aria-label={`Fremgangsmåte for ${s.title.trim() || `seksjon ${n + 1}`}`}
              onChange={e => patchSection(s.id, { instructions: e.target.value })} rows={3}
              style={{ width: '100%', resize: 'vertical' }} />
          </div>
        ))}
      </div>

      <div style={{ display: 'flex', gap: 8, marginTop: 4 }}>
        <button onClick={onCancel} className="btn ghost" style={{ flex: 1, justifyContent: 'center' }}>Avbryt</button>
        <button onClick={() => void submit()} className="btn primary"
          style={{ flex: 1, justifyContent: 'center', opacity: (!draft.name.trim() || saving) ? 0.4 : 1 }}>
          {saving ? 'Lagrer…' : recipe ? 'Lagre endring' : 'Legg til oppskrift'}
        </button>
      </div>
      {onDelete && (
        <button onClick={onDelete} className="btn danger sm" style={{ alignSelf: 'flex-start', marginTop: 8 }}>
          Slett oppskrift
        </button>
      )}
    </div>
  );
}
