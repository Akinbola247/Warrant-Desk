import { useState } from 'react';
import { useRequesters, useRules } from '../../lib/queries';
import { countryName } from '../../lib/countries';
import { Await, CountryField, Empty, Head, Sec, Term } from '../../ui/kit';
import { RuleTable } from '../../ui/rules';

export default function Rules() {
  const rules = useRules();
  const requesters = useRequesters().data?.requesters;
  const [picked, setPicked] = useState('');
  return (
    <>
      <Head title="What authorities may ask for" sub="Limits depend on the country where the account holder was verified. The network enforces them automatically." />
      <Await q={rules} what="The rules could not be loaded">
        {({ profiles, countries }) => {
          if (!Object.keys(profiles).length) return <Empty icon="globe" title="No rules have been set yet">Until custodians vote on some, no authority can file a warrant anywhere.</Empty>;
          const country = picked || Object.keys(countries)[0] || requesters?.[0]?.country || 'GB';
          const name = countries[country] ?? 'baseline';
          const others = Object.entries(profiles).filter(([p]) => p !== name);
          return (
            <>
              <div className="filters"><CountryField label="Country" value={country} onChange={setPicked} /></div>
              {profiles[name] ? (
                <>
                  <p className="sumline">{countryName(country)} uses the <b>{name}</b> <Term k="rules" />.</p>
                  <RuleTable rules={profiles[name]} />
                </>
              ) : <Empty icon="globe" title="No rules are set for this country yet">Authorities cannot file warrants about accounts verified here until custodians vote on rules.</Empty>}
              {others.length > 0 && (
                <Sec title="Other rule sets">
                  {others.map(([p, r]) => {
                    const used = Object.entries(countries).filter(([, x]) => x === p).map(([c]) => countryName(c));
                    return <details key={p}><summary>{p}</summary><p>{p === 'baseline' ? 'Used by every country that has no rule set of its own.' : used.length ? `Used in ${used.join(', ')}.` : 'Not used by any country yet.'}</p><RuleTable rules={r} /></details>;
                  })}
                </Sec>
              )}
            </>
          );
        }}
      </Await>
    </>
  );
}
