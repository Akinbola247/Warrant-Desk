import { useRules } from '../../lib/queries';
import { Country, Empty, Loading, PageHead, Tag } from '../../ui/kit';
import { KIND_NAMES } from '../../lib/describe';

type Rule = { max_window_days: number; max_embargo_days: number; expiry_days: number };

function appliesIn(codes: string[]) {
  return codes.map((c, i) => <span key={c}>{i > 0 && ', '}<Country code={c} /></span>);
}

/** Profiles are archived as `{ "<kind>": Rule }` maps. */
function ruleFor(rules: unknown, kind: number): Rule | undefined {
  if (!rules || typeof rules !== 'object') return undefined;
  return (rules as Record<string, Rule>)[String(kind)];
}

export default function Rules() {
  const rules = useRules();
  if (rules.isLoading) return <Loading />;
  const profiles = Object.entries(rules.data?.profiles ?? {});
  const countries = Object.entries(rules.data?.countries ?? {});
  return (
    <div className="stack-l">
      <PageHead
        title="Rules by country"
        sub="Each country uses a scope profile: which kinds of authority may file there, the longest period one warrant may cover, how long a holder notice may be delayed, and how long an approval lasts. Rules change only by a two-of-three custodian vote."
      />
      {!profiles.length ? (
        <Empty icon="scale" title="No scope profile has been set yet">Until one is, no authority can file anywhere.</Empty>
      ) : (
        profiles.map(([name, r]) => {
          const used = countries.filter(([, p]) => p === name).map(([c]) => c);
          return (
            <section key={name} className="card">
              <div className="card-h">
                <div className="grow">
                  <h3>Profile <span className="mono">{name}</span></h3>
                  <p>
                    {name === 'baseline'
                      ? <>The default for every country that has not been given its own profile.{used.length > 0 && <> Also recorded for {appliesIn(used)}.</>}</>
                      : used.length ? <>Applies in {appliesIn(used)}</> : 'Not used by any country yet'}
                  </p>
                </div>
              </div>
              <div className="scroll-x">
                <table className="t">
                  <thead><tr><th>Authority kind</th><th className="right">Longest period</th><th className="right">Longest seal</th><th className="right">Approval lasts</th></tr></thead>
                  <tbody>
                    {KIND_NAMES.map((k, i) => {
                      const rule = ruleFor(r, i);
                      return (
                        <tr key={k}>
                          <th>{k}</th>
                          {rule ? (
                            <>
                              <td className="right num">{rule.max_window_days} days</td>
                              <td className="right num">{rule.max_embargo_days ? `${rule.max_embargo_days} days` : <span className="muted">Never sealed</span>}</td>
                              <td className="right num">{rule.expiry_days} days</td>
                            </>
                          ) : <td colSpan={3} className="right"><Tag tone="mut">May not file</Tag></td>}
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </section>
          );
        })
      )}
      {countries.length > 0 && (
        <section className="card">
          <div className="card-h"><h3>Countries</h3></div>
          <div className="scroll-x">
            <table className="t">
              <thead><tr><th>Country</th><th>Profile</th></tr></thead>
              <tbody>{countries.map(([c, p]) => <tr key={c}><th><Country code={c} /></th><td className="mono">{p}</td></tr>)}</tbody>
            </table>
          </div>
        </section>
      )}
    </div>
  );
}
