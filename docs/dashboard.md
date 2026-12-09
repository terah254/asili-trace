# Dashboard and metrics

Since Milestone 7, staff sign in to the web app at `/login` with their email address and password (SPEC section 7.11). Clerks use the field app with their PIN instead.

## Signing in

- **Tokens:** the web server signs in to the API and keeps the API's tokens in two cookies. The page's own scripts can't read them, because they're httpOnly.
- **Cookies:** they're `SameSite=Strict`, and `Secure` over https.
- **Requests:** the browser only talks to this site. Its server adds the token to each request it passes to the API, and refreshes the token when it expires.
- **Cross-site protection:** every request that changes something must carry the `x-asili-request` header. Other sites can't add it, so they can't act for someone who is signed in.
- **Blocked paths:** sign-in and callback paths are never passed on.

Each page only shows what the user's role can use. The API checks every request anyway, so hiding a link is only for convenience.

## Pages

| Page       | Who                                               | What it does                                                                                          |
| ---------- | ------------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| Overview   | Everyone                                          | Anchoring status, with a banner for batches unconfirmed after 30 minutes, and open flags              |
| Deliveries | Clerks, managers, admins                          | The latest 100 deliveries                                                                             |
| Farmers    | Clerks, managers, admins                          | The latest 100 farmers and their consent                                                              |
| Plots map  | Clerks, managers, admins                          | The cooperative's plots, coloured by status                                                           |
| Lots       | Managers, processors, exporters, auditors, admins | Lots, and building a lot: add inputs, close, dispatch. Risk checks, the GeoJSON and the evidence pack |
| Dispatches | Managers, processors, exporters, auditors, admins | Dispatches sent and received, and receiving them                                                      |
| Processing | Managers, processors, exporters                   | Recording a transformation                                                                            |
| Flags      | Managers, processors, exporters, admins           | Explaining and resolving flags, with a written reason                                                 |
| Payments   | Managers, admins                                  | Payments, and recording or importing them ([payments.md](payments.md))                                |
| Metrics    | Managers, processors, exporters, admins           | The metrics below, with a CSV download                                                                |

- **The map has no background map**, so no plot locations go to a map tile service. Plots are drawn from their own coordinates.
- **Auditors** can read the lots shared with their organisation, such as an importer's, and download the EUDR files ([compliance.md](compliance.md)).

`TODO(confirm-with-partner)`: whether the pilot needs a background map, and which provider.

## Metrics

`GET /metrics` and `GET /metrics.csv` count directly from the database:

- **Admins** see the whole platform, or one organisation with `?organisationId=`.
- **Everyone else** sees their own organisation.

The tests compare every number with a separate count made with Prisma.

| Metric                                                          | What it counts                                                                |
| --------------------------------------------------------------- | ----------------------------------------------------------------------------- |
| `farmers`, `farmersWithConsent`                                 | Farmers, and those whose consent is given and not withdrawn                   |
| `plotsMapped`, `plotPolygons`, `plotPoints`, `mappedAreaHa`     | Plots that aren't rejected, by how they were mapped, and the boundaries' area |
| `deliveries`, `kgByCrop`                                        | Deliveries, and kilograms delivered of each crop                              |
| `events`, `eventsAnchored`                                      | Records, and those in batches confirmed on Hedera                             |
| `flagsRaised`, `flagsOpen`, `flagsExplained`, `flagsResolved`   | Flags by status                                                               |
| `payments`, `paymentsKes`, `paymentsVerified`, `deliveriesPaid` | Payments, their total, those M-Pesa confirmed, and deliveries matched to one  |
| `verifyPageViews`                                               | Requests for the public verify and origin pages, for the whole platform       |

**Page views:** the API counts each request for a public record, lot history or origin page, per day in Kenya time. It keeps no address, record or visitor details. A count is of requests, so "Check again" counts again.
