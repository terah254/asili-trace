# Deforestation risk checks, the EUDR GeoJSON export and evidence packs

Since Milestone 6, the platform can check each plot's deforestation risk with [Whisp](https://github.com/forestdatapartnership/whisp) (SPEC section 7.6). It can also export an export lot's plots in the EU's GeoJSON format, and put together an evidence pack for the lot (SPEC section 7.7).

**A risk check is not a compliance decision.** The agent gives a risk assessment, which is one input to due diligence. The importer stays responsible for its own due diligence under the EU Deforestation Regulation (EUDR). The platform never says that anything is "EUDR compliant". Every page and file that shows a risk level says this.

## How a check works

1. A cooperative manager checks a plot, or an auditor checks every plot an export lot came from.
2. The API works out each plot's geometry exactly as the EUDR GeoJSON export writes it. It sends the geometries to the ML service's compliance agent, with plot IDs and crops but no names.
3. The agent runs Whisp, or makes up a result in test mode. It then signs a verdict for each plot with its Ed25519 key.
4. The API checks each verdict before saving it:
   - The verdict is for the right plot and for the shape that was sent.
   - Its hash is correct.
   - The signature is valid.
5. The API saves each verdict that passes in `compliance_check` and records a `compliance_check.recorded` event, which is anchored on Hedera.
6. A "high risk" result raises a high `deforestation_risk` flag on the plot. "More information needed" raises a medium one. Neither blocks anything. A manager explains or resolves the flag in writing, as for other flags.

A plot that couldn't be checked gets a "not run" status with the reason, and nothing is saved.

### The verdict

The agent signs this object (SPEC section 7.6):

```json
{
  "plot_id": "0190a0b0-0000-7000-8000-000000000001",
  "tool": "whisp",
  "tool_version": "3.0.0a25",
  "risk_level": "low",
  "checked_at": "2026-12-08T09:00:00.000Z",
  "input_geometry_hash": "ca7b2732…"
}
```

- `risk_level` is `low`, `more_info_needed` or `high`. It comes from Whisp's perennial-crop risk, which applies to coffee and macadamia trees.
- `input_geometry_hash` is the SHA-256 of the canonical JSON of `{"geometry": …, "salt": …}`. The geometry is the plot's feature in the GeoJSON export, and the salt is 16 random bytes.
  - With the salt, anyone who has the GeoJSON can check that the verdict covers that exact shape.
  - Without the salt, the public event can't be used to test guesses of where a plot is.
  - The salt is only in the database and the evidence pack.
- **Signature:** Ed25519, over the verdict's canonical JSON (RFC 8785).
- **Verdict hash:** the SHA-256 of the same canonical bytes.

To check a verdict:

1. Canonicalise it with RFC 8785.
2. Check the base64 signature with the agent's base64 public key. The key is in the event and in the evidence pack.

The verify page does this in the browser, and `verifyVerdictSignature` in `packages/shared` does it in code. Python and TypeScript tests share one test vector, so both sides produce the same bytes.

## Modes

The ML service's `WHISP_MODE` setting chooses the mode:

| Mode      | What it does                                                                                                                       |
| --------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| `mock`    | Makes up repeatable results for tests and CI. The tool is `whisp-mock`, and the result and the verify page say "Test result".      |
| `package` | Runs Whisp with the `openforis-whisp` package on Google Earth Engine. If that can't run, every plot is "not run", with the reason. |

`mock` is the default. Its results are not assessments. Use `package` for real checks.

### Set up the signing key

The agent checks nothing until it has a key. `node infra/init-env.mjs` generates one in `.env`, as for the other keys. To make one yourself, run this in `services/ml`:

```sh
uv run python -m app.cli agent-key
```

It prints `AGENT_SIGNING_KEY=…`. Put that line in `.env` and keep it secret. It also prints the public key, which anyone can use to check signatures. Each check also saves the public key it was checked with, so old verdicts can still be checked after the key changes.

### Run Whisp for real

1. You need a Google Cloud project that is registered for Earth Engine. Whisp's documentation explains how to set one up.
2. Build the ML image with Whisp. It's left out by default because it adds about 1 GB.

   ```sh
   WHISP_INSTALL=1 docker compose build ml
   ```

3. Set `WHISP_MODE=package` and `GEE_PROJECT_ID` in `.env`.
4. Give the container Earth Engine credentials. The simplest way is a service account key file. Mount it into the `ml` container and set `GEE_SERVICE_ACCOUNT_FILE` to its path inside the container.

The adapter follows the Whisp README:

1. It signs in to Earth Engine's high-volume endpoint.
2. It writes the plots to a temporary GeoJSON file, with `plot_id` as the external ID.
3. It calls `whisp_formatted_stats_geojson_to_df`, then `whisp_risk`, and reads the `risk_pcrop` column.

The tool's full output for each plot is saved in `compliance_check.result`.

**Earth Engine gets the plots' exact geometries**, though never names. See the [data processing register](data-processing-register.md#deforestation-risk-checks).

**Version:** `openforis-whisp` 3.0.0a25 is a pre-release. It is pinned in `uv.lock`, as the optional `whisp` extra. A test with an installed copy, without Earth Engine credentials, showed that the package loads and that the agent reports "Could not sign in to Google Earth Engine". The real Earth Engine run has not been tested, because it needs a Google Cloud project.

## The EUDR GeoJSON file

`GET /lots/:id/eudr-geojson` returns a GeoJSON FeatureCollection with one feature for each plot the lot came from, through its whole history.

It follows the European Commission's [EUDR GeoJSON File Description](https://eudr.webcloud.ec.europa.eu/tracesnt/help/eudr-documentation/operator/geojson-description.html) (updated 17 August 2026) and RFC 7946:

- **Coordinates:** WGS 84, in longitude, latitude order. Each is written with exactly 6 decimal places, such as `36.500000`, because the EUDR system cuts coordinates to 6.
- **Duplicates:** positions that rounding made the same as the one before are removed. The EC lists such duplicates as a common error.
- **Polygons:**
  - Each is closed, doesn't cross itself and isn't a straight line.
  - Its outer ring is counterclockwise (RFC 7946).
  - Plots over 4 ha are always polygons.
- **Holes:** the EUDR system refuses them. A plot with a hole is exported as its outer boundary, which covers more land than the plot, and `plots.csv` says so.
- **Rounding:** if rounding spoils a polygon of 4 ha or less, a point inside it is exported with its `Area`. A plot over 4 ha that rounding spoils can't be exported and needs mapping again. This only happens to very thin shapes.
- **Properties:**
  - `ProducerCountry` is `KE`.
  - `ProductionPlace` is the plot ID.
  - `Area`, in hectares as a number, is set only for points that stand in for a polygon. For a point plot, the EUDR system assumes 4 ha.
  - `ProducerName` is left out, because it's a person's name and the format makes it optional.
- **Size:** the file must be under 25 MB.

The API refuses to give out a file that leaves a plot out or that the validator rejects.

`validateEudrGeoJson` in `packages/shared` checks all of these rules. The tests run it on every export and also ask PostGIS whether each geometry is valid.

## The evidence pack

`GET /lots/:id/evidence-pack` returns a ZIP file:

| File                     | What's in it                                                                                                        |
| ------------------------ | ------------------------------------------------------------------------------------------------------------------- |
| `summary.pdf`            | One page: plots, risk levels, flags, the verification link and the disclaimer                                       |
| `plots.geojson`          | The EUDR GeoJSON file, as above                                                                                     |
| `plots.csv`              | Each plot's area, capture method, GPS accuracy, how it was exported, and its latest risk check                      |
| `genealogy.json`         | The deliveries, lots, processing and dispatches that made the lot. Deliveries name plots, never farmers             |
| `genealogy.epcis.json`   | The same history as an EPCIS 2.0 document                                                                           |
| `compliance-checks.json` | Every check of the plots, with the signed verdict, public key, geometry, salt, the tool's output and the event link |
| `flags.json`             | Flags on the lots, deliveries and plots, with their explanations                                                    |
| `verification.csv`       | A link to the verify page for the lot and for each record                                                           |
| `README.txt`             | What each file is, and what is missing if the pack is incomplete                                                    |

The pack is made even if some plots can't be exported, and then it says it is incomplete. Links use `PUBLIC_WEB_URL`.

## Who can do what

| Action                                     | Who                                                                                                                     |
| ------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------- |
| Check one plot                             | Its cooperative's manager                                                                                               |
| Check a lot's plots                        | An auditor of an organisation the lot is shared with, or a cooperative manager whose cooperative owns every plot        |
| See a plot's checks                        | Its cooperative's staff, and admins                                                                                     |
| Download the GeoJSON file or evidence pack | Admins, auditors of an organisation the lot is shared with, and a cooperative manager whose cooperative owns every plot |
| See a check on the public verify page      | Anyone. The event has the risk level, the verdict and the signature, but no location                                    |

A lot is shared with an organisation when that organisation made it, holds it or was sent it. An importer's auditor gets access when the exporter dispatches the lot to the importer.

Processors and exporters can't see plot locations (SPEC section 6), so they can't download these files. `TODO(confirm-with-partner)`: whether exporters, who often prepare the importer's information, should be able to.

## Endpoints

| Endpoint                            | What it does                                                                                                                                    |
| ----------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| `POST /plots/:id/compliance-checks` | Checks one plot                                                                                                                                 |
| `GET /plots/:id/compliance-checks`  | The plot's checks, oldest first                                                                                                                 |
| `POST /lots/:id/compliance-checks`  | Checks the lot's plots that have no check yet, or all of them with `{"recheck": true}`. Up to 200 at a time; `remaining` says how many are left |
| `GET /lots/:id/eudr-geojson`        | The EUDR GeoJSON file                                                                                                                           |
| `GET /lots/:id/evidence-pack`       | The evidence pack (ZIP)                                                                                                                         |

On the ML service, which only the API should reach:

| Endpoint                 | What it does                                             |
| ------------------------ | -------------------------------------------------------- |
| `POST /compliance/check` | Checks up to 100 plots and signs a verdict for each      |
| `GET /compliance/agent`  | The mode, the public key, and whether the agent is ready |
