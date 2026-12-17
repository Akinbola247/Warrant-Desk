import { useState } from 'react';
import { useLog, useWarrants } from '../../lib/queries';
import { type Area, describe } from '../../lib/describe';
import { dateTime } from '../../lib/format';
import { useNames } from '../../lib/names';
import { useTab } from '../../lib/useTab';
import { Await, Btn, Empty, Head, Lnk, Rows, SelectField, Table, Tabs, TextField, TxLink, WARRANT_STATUS } from '../../ui/kit';
import { WarrantRow } from '../../ui/warrant';

const AREAS: [Area | 'all', string][] = [['all', 'All areas'], ['warrant', 'Warrants'], ['council', 'Custodians and votes'], ['authority', 'Authorities'], ['rules', 'Rules'], ['account', 'Accounts']];
const PAGE = 50;

/** The warrant an event is about, when it is about one. */
export const eventWarrant = (name: string, fields: Record<string, unknown>) =>
  (fields.id !== undefined && (/^warrant_(?!refused)/.test(name) || name === 'disclosure_attested' || name === 'subject_revealed' || name === 'jurisdiction_violation') ? String(fields.id) : undefined);

function Warrants() {
  const warrants = useWarrants();
  const [q, setQ] = useState('');
  const [status, setStatus] = useState('all');
  const [shown, setShown] = useState(PAGE);
  return (
    <Await q={warrants} what="The warrants could not be loaded">
      {({ warrants: all }) => {
        if (!all.length) return <Empty icon="log" title="No warrants have been filed" action={<Btn to="/public/authorities">See who can file</Btn>}>The first one will appear here the moment an authority files it.</Empty>;
        const needle = q.trim().toLowerCase();
        const list = all.filter((w) => (status === 'all' || w.status === status) && (!needle || [`#${w.id}`, w.requesterName, w.reference, w.subject.named, w.revealed].some((x) => x?.toLowerCase().includes(needle))));
        const n = (s: string) => all.filter((w) => w.status === s).length;
        return (
          <>
            <p className="sumline"><b>{all.length}</b> filed · <b>{n('pending')}</b> waiting for custodians · <b>{n('rejected')}</b> refused · <b>{n('disclosed')}</b> opened</p>
            <div className="filters">
              <TextField label="Search" value={q} onChange={setQ} mode="search" placeholder="Number, authority, reference or account" />
              <SelectField label="Status" value={status} onChange={setStatus} options={[['all', 'Any status'], ...Object.entries(WARRANT_STATUS).map(([k, v]) => [k, v[0]] as [string, string])]} />
            </div>
            {list.length ? <Rows>{list.slice(0, shown).map((w) => <WarrantRow key={w.id} w={w} to={`/public/warrants/${w.id}`} />)}</Rows>
              : <Empty icon="search" title="No warrant matches" action={<Btn onClick={() => { setQ(''); setStatus('all'); }}>Clear search</Btn>}>Try a warrant number, an authority’s name or a reference.</Empty>}
            {list.length > shown && <div className="acts more"><Btn onClick={() => setShown(shown + PAGE)}>Show more</Btn></div>}
          </>
        );
      }}
    </Await>
  );
}

function Events() {
  const log = useLog();
  const names = useNames();
  const [area, setArea] = useState<string>('all');
  const [shown, setShown] = useState(PAGE);
  return (
    <Await q={log} what="The events could not be loaded">
      {({ entries }) => {
        const list = entries.map((e) => ({ e, d: describe(e, names) })).filter((x) => area === 'all' || x.d.area === area);
        return (
          <>
            <div className="filters"><SelectField label="Area" value={area} onChange={setArea} options={AREAS} /></div>
            {!list.length ? <Empty icon="log" title="Nothing is recorded here yet" /> : (
              <Table
                cols={['What happened', 'Area', 'When', 'Proof']}
                rows={list.slice(0, shown).map(({ e, d }) => {
                  const id = eventWarrant(e.name, e.fields);
                  return { key: e.id, cells: [<><b>{id ? <Lnk to={`/public/warrants/${id}`}>{d.title}</Lnk> : d.title}</b>{d.detail && <span className="under">{d.detail}</span>}</>, AREAS.find(([k]) => k === d.area)![1], dateTime(e.at), <TxLink tx={e.tx} />] };
                })}
              />
            )}
            {list.length > shown && <div className="acts more"><Btn onClick={() => setShown(shown + PAGE)}>Show more</Btn></div>}
          </>
        );
      }}
    </Await>
  );
}

export default function Log() {
  const [tab, setTab] = useTab(['warrants', 'events'] as const, 'warrants');
  return (
    <>
      <Head title="Warrants and events" sub="Every request to see someone’s records, and what the custodians decided. Anyone can read this." />
      <Tabs tabs={[['warrants', 'Warrants'], ['events', 'All events']]} value={tab} onChange={setTab} />
      {tab === 'warrants' ? <Warrants /> : <Events />}
    </>
  );
}
