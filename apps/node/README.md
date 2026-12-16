# Custodian node

Holds one seat's share of the Warrant Desk auditor key (2-of-3). The node:

- **Generates the key with the other two nodes.** No node, and not the operator, ever holds the whole key. It posts its public share on-chain, and the registry checks the three shares are consistent before it activates the network.
- **Reshares when a custodian is replaced or shares are refreshed.** The auditor key stays the same.
- **Answers disclosure requests for approved warrants only.** It discloses only the subject's transfers and withdrawals in the warrant's period. Each partial decryption carries a proof bound to the warrant. The disclosure is sealed to the warrant's on-chain delivery key, and the node attests what it disclosed on-chain.
- **Refuses on the record.** Requests for warrants that are not approved, have expired, or name the wrong sealed subject are logged on-chain.
- **Unseals sealed warrants** it disclosed when their embargo ends.

The node indexes the token's events from the chain itself and never relies on the operator for scope.

## Set up

```sh
pnpm install
pnpm --filter custodian-node keygen
```

Send the printed **node address** to the operator, who seats you with it, and fund it with a little XLM. Keep `NODE_SECRET` and `STATE_KEY` in the node's environment and in an offline backup.

| Variable | |
|---|---|
| `SEAT` | Your seat: 1, 2 or 3 |
| `NODE_SECRET` | The node key's secret (`S…`) |
| `STATE_KEY` | 64 hex chars; encrypts the key share at rest |
| `PEERS` | The other nodes, e.g. `{"2":"https://node-b.example.org","3":"https://node-c.example.org"}` |
| `DATA_DIR` | Persistent directory, default `./data` |
| `WD_NETWORK` | Default `testnet` |
| `PORT` | Default `8090` |

```sh
pnpm --filter custodian-node start
```

Back up `DATA_DIR/state.enc` together with `STATE_KEY`. Losing both loses your share; the council can then refresh shares (2 of 3 custodians approve) and you rejoin with a new one.

## Endpoints

| | |
|---|---|
| `GET /status` | Seat, round, share epoch and public share, index height |
| `POST /warrants/:id/disclosure` | Disclose an approved warrant; sealed warrants need `{subject, salt}` |
| `GET /warrants/:id/disclosure` | This node's sealed disclosure |
| `GET /dkg/:round/dealing/:seat` | Signed, sealed dealing for a peer (key generation) |
| `GET /index/events` | Indexed token events, for a peer filling a gap |
