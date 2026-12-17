/**
 * The layered help: words explained in place, a note before a first important
 * action, a short tour for each kind of workspace, and the Help panel.
 */
import { type ReactNode, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useNavigate } from 'react-router-dom';
import { useMe } from '../lib/queries';
import { useTiers } from '../lib/limits';
import { useSeen, writeSeen } from '../lib/seen';
import { homeOf, useWorkspace } from '../lib/workspace';
import { ExplainContext, type Explainer, type FirstKey, type TermKey } from './explain';
import { Btn, Dialog, Lnk, Row, Rows, TextField, toast, useModal } from './kit';
import { FIRST, GLOSSARY, TOURS, type TourStep, helpQuestions } from './words';

const cap = (s: string) => s[0].toUpperCase() + s.slice(1);

// ---------------------------------------------------------------- placing things beside things

const GAP = 12;

/** Puts a card under its subject, or above, or beside it, always on the screen. */
function place(card: HTMLElement, r: { left: number; right: number; top: number; bottom: number }) {
  const w = card.offsetWidth;
  const h = card.offsetHeight;
  const W = window.innerWidth;
  const H = window.innerHeight;
  let x = Math.min(r.left, W - w - GAP);
  let y = r.bottom + GAP;
  if (y + h > H - GAP) y = r.top - h - GAP;
  if (y < GAP) {
    y = Math.min(H - h - GAP, r.top);
    x = r.right + 14 + w > W - GAP ? r.left - w - 14 : r.right + 14;
  }
  card.style.left = `${Math.max(GAP, Math.min(x, W - w - GAP))}px`;
  card.style.top = `${Math.max(GAP, Math.min(y, H - h - GAP))}px`;
}

function useFollow(update: () => void, deps: unknown[]) {
  useLayoutEffect(() => {
    update();
    window.addEventListener('resize', update);
    window.addEventListener('scroll', update, true);
    return () => {
      window.removeEventListener('resize', update);
      window.removeEventListener('scroll', update, true);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);
}

function Pop({ anchor, label, className = '', onClose, children }: { anchor: HTMLElement; label: string; className?: string; onClose: () => void; children: ReactNode }) {
  const ref = useModal(onClose);
  useFollow(() => ref.current && place(ref.current, anchor.getBoundingClientRect()), [anchor]);
  useEffect(() => {
    const onDown = (e: MouseEvent) => !ref.current?.contains(e.target as Node) && onClose();
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, [onClose, ref]);
  return createPortal(<div className={`pop ${className}`} role="dialog" aria-label={label} ref={ref} data-modal tabIndex={-1}>{children}</div>, document.body);
}

// ---------------------------------------------------------------- tours

const shown = (sel: string) => [...document.querySelectorAll<HTMLElement>(sel)].find((e) => e.getClientRects().length > 0 && getComputedStyle(e).visibility !== 'hidden');

/** The subject of a step, or the closest thing to it on this screen size. */
function target(name: string): HTMLElement | undefined {
  const exact = shown(`[data-tour="${name}"]`);
  if (exact) return exact;
  return /^(nav-|help|ws)/.test(name) ? shown('[data-tour="menu"]') : undefined;
}

function Tour({ steps, onEnd }: { steps: TourStep[]; onEnd: (finished: boolean) => void }) {
  const [i, setI] = useState(0);
  const [, title, body] = steps[i];
  const last = i === steps.length - 1;
  const spot = useRef<HTMLDivElement>(null);
  const card = useModal(() => onEnd(false));
  useEffect(() => {
    // Newer browsers return a promise here; an effect must not.
    void target(steps[i][0])?.scrollIntoView({ block: 'nearest' });
  }, [i, steps]);
  useFollow(() => {
    const el = target(steps[i][0]);
    if (!spot.current || !card.current) return;
    if (!el) {
      spot.current.style.display = 'none';
      return;
    }
    const r = el.getBoundingClientRect();
    const top = Math.max(r.top, 4);
    const bottom = Math.min(r.bottom, window.innerHeight - 4);
    Object.assign(spot.current.style, { display: 'block', left: `${r.left - 6}px`, top: `${top - 6}px`, width: `${r.width + 12}px`, height: `${bottom - top + 12}px` });
    place(card.current, { left: r.left, right: r.right, top, bottom });
  }, [i]);
  return createPortal(
    <>
      <div className="spot" ref={spot} />
      <div className="pop tourpop" role="dialog" aria-label={`Tour, step ${i + 1} of ${steps.length}`} ref={card} data-modal tabIndex={-1}>
        <h3>{title}</h3>
        <p aria-live="polite">{body}</p>
        <div className="pf">
          <span>{i + 1} of {steps.length}</span>
          {!last && <Lnk onClick={() => onEnd(false)}>Skip the tour</Lnk>}
          {i > 0 && <Btn sm onClick={() => setI(i - 1)}>Back</Btn>}
          <Btn sm kind="pri" onClick={() => (last ? onEnd(true) : setI(i + 1))}>{last ? 'Finish' : 'Next'}</Btn>
        </div>
      </div>
    </>,
    document.body,
  );
}

const START = 'wd-tour';
const startTour = () => window.dispatchEvent(new Event(START));

/** Offers the tour on a workspace's first page, and runs it there. */
export function TourHost() {
  const me = useMe().data;
  const ws = useWorkspace();
  const [seen, mark] = useSeen(me?.user.id);
  const [steps, setSteps] = useState<TourStep[] | null>(null);
  const kind = `tour-${ws.kind}`;
  const run = useCallback(() => {
    const all = ws.kind === 'personal' && shown('[data-tour="setup"]') ? TOURS['personal-new'] : TOURS[ws.kind];
    const here = all.filter(([t]) => target(t));
    if (here.length) setSteps(here);
  }, [ws.kind]);
  useEffect(() => {
    // Started from Help: the page may still be loading what the tour points at.
    let t = 0;
    const on = () => { t = window.setTimeout(run, 700); };
    window.addEventListener(START, on);
    return () => {
      window.removeEventListener(START, on);
      window.clearTimeout(t);
    };
  }, [run]);
  if (steps) {
    return <Tour steps={steps} onEnd={(finished) => { setSteps(null); mark(kind, 'done'); if (finished) toast('That’s the tour. Help can run it again at any time.'); }} />;
  }
  if (!me || seen[kind]) return null;
  return (
    <div className="offer" role="region" aria-label="Tour">
      <p><b>New here?</b> Take a short look round. It takes under a minute.</p>
      <div className="acts">
        <Btn sm kind="pri" onClick={run}>Show me</Btn>
        <Btn sm onClick={() => { mark(kind, 'later'); toast('OK. You can start the tour from Help.'); }}>Later</Btn>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- the Help panel

function HelpPanel({ onClose }: { onClose: () => void }) {
  const me = useMe().data;
  const ws = useWorkspace();
  const nav = useNavigate();
  const [seen] = useSeen(me?.user.id);
  const tiers = useTiers();
  const [q, setQ] = useState('');
  const words = Object.values(GLOSSARY).filter(([a, b]) => `${a} ${b}`.toLowerCase().includes(q.trim().toLowerCase())).sort((a, b) => a[0].localeCompare(b[0]));
  return (
    <Dialog side title="Help" onClose={onClose} footer={<Btn onClick={onClose}>Close</Btn>}>
      <Rows><Row icon="doc" title="Read the guide" onClick={() => { onClose(); nav('/docs'); }}>Step by step, for every kind of account</Row></Rows>
      {me && (
        <Rows>
          <Row icon="compass" title={seen[`tour-${ws.kind}`] === 'done' ? 'Take the tour again' : 'Take the tour'} onClick={() => { onClose(); nav(homeOf(ws)); startTour(); }}>A short look round this workspace</Row>
          <Row icon="info" title="Show first-time explanations again" onClick={() => { writeSeen(me.user.id, (s) => Object.fromEntries(Object.entries(s).filter(([k]) => !k.startsWith('first-')))); onClose(); toast('First-time explanations will show again'); }}>The short notes that appear before important actions</Row>
        </Rows>
      )}
      <h3>Common questions</h3>
      {helpQuestions(tiers).map(([a, b]) => <details key={a}><summary>{a}</summary><p>{b}</p></details>)}
      <h3>Words we use</h3>
      <TextField label="Find a word" value={q} onChange={setQ} placeholder="For example custodian" mode="search" />
      {words.length ? <dl className="gl">{words.map(([a, b]) => <div key={a}><dt>{cap(a)}</dt><dd>{b}</dd></div>)}</dl> : <p>No word matches.</p>}
    </Dialog>
  );
}

// ---------------------------------------------------------------- everything together

type Open = { kind: 'term'; k: TermKey; anchor: HTMLElement } | { kind: 'first'; k: FirstKey; anchor: HTMLElement; then: () => void };

export function ExplainProvider({ children }: { children: ReactNode }) {
  const user = useMe().data?.user.id;
  const [seen, mark] = useSeen(user);
  const [open, setOpen] = useState<Open | null>(null);
  const [help, setHelp] = useState(false);
  const known = useRef(seen);
  known.current = seen;
  const value = useMemo<Explainer>(() => ({
    first: (k, anchor, then) => (!user || known.current[`first-${k}`] ? then() : setOpen({ kind: 'first', k, anchor, then })),
    term: (k, anchor) => setOpen({ kind: 'term', k, anchor }),
    openHelp: () => setHelp(true),
  }), [user]);
  const close = useCallback(() => setOpen(null), []);
  return (
    <ExplainContext.Provider value={value}>
      {children}
      {help && <HelpPanel onClose={() => setHelp(false)} />}
      {open?.kind === 'term' && (
        <Pop anchor={open.anchor} label={GLOSSARY[open.k][0]} onClose={close}>
          <h3>{cap(GLOSSARY[open.k][0])}</h3>
          <p>{GLOSSARY[open.k][1]}</p>
          <div className="pf"><Btn sm onClick={close}>Got it</Btn></div>
        </Pop>
      )}
      {open?.kind === 'first' && (
        <Pop anchor={open.anchor} label={FIRST[open.k].title} className="first" onClose={close}>
          <h3>{FIRST[open.k].title}</h3>
          <p>{FIRST[open.k].body}</p>
          <dl>
            <div><dt>Can it be undone?</dt><dd>{FIRST[open.k].undo}</dd></div>
            <div><dt>You need</dt><dd>{FIRST[open.k].need}</dd></div>
            <div><dt>What happens next</dt><dd>{FIRST[open.k].next}</dd></div>
          </dl>
          <div className="pf">
            <span>Shown once</span>
            <Btn sm onClick={close}>Not now</Btn>
            <Btn sm kind="pri" onClick={() => { const { k, then } = open; close(); mark(`first-${k}`); then(); }}>Continue</Btn>
          </div>
        </Pop>
      )}
    </ExplainContext.Provider>
  );
}
