# Data processing register

This page lists the personal data the software handles as of Milestone 5, to support Kenya's Data Protection Act 2019. Update it whenever that changes.

> **Draft, not legal advice.** The software team wrote this from what the code does. Before using real data, each pilot partner needs to confirm or complete everything marked `TODO(confirm-with-partner)` with a data protection adviser. **Don't use the system with real farmers until then.**

## Who is responsible

| Topic                              | Status                                                                                                                          |
| ---------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| Data controller                    | `TODO(confirm-with-partner)`: the spec says cooperatives own the data, so each pilot cooperative is expected to be a controller |
| Data processor                     | `TODO(confirm-with-partner)`: expected to be whoever runs the platform, with a written agreement with each cooperative          |
| Registration with the regulator    | `TODO(confirm-with-partner)`: check whether each organisation must register with the Office of the Data Protection Commissioner |
| Contact for questions and requests | `TODO(confirm-with-partner)`                                                                                                    |
| Impact assessment                  | `TODO(confirm-with-partner)`: check whether one is needed, given the use of national IDs and exact farm locations               |

## Processing activities

The lawful basis hasn't been confirmed for any of these. Where an adviser needs to decide, the table gives a starting point only. The software requires farmer consent, but that alone doesn't decide the legal basis. It also doesn't decide what can be kept after consent is withdrawn.

| #   | Activity                    | Whose data      | Personal data                                                                                                                                                                                                                  | Purpose                                                           | Lawful basis: `TODO(confirm-with-partner)`           |
| --- | --------------------------- | --------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------- | ---------------------------------------------------- |
| 1   | Farmer register             | Farmers         | Name, member number, optional phone, national ID and gender                                                                                                                                                                    | Identify members, support traceability and find duplicates        | Consent is the starting point                        |
| 2   | Consent records             | Farmers         | Text version, channel, times, and which staff member recorded it                                                                                                                                                               | Show what was agreed and respect withdrawals                      | Confirm, including for records kept after withdrawal |
| 3   | Plot mapping                | Farmers         | Exact location, area, capture time, GPS accuracy, and which device and user                                                                                                                                                    | Show where the crop was grown and find incorrect or fake plots    | Consent is the starting point                        |
| 4   | Deliveries                  | Farmers         | Crop, weight, grade, time, collection point, and which clerk                                                                                                                                                                   | Link the crop to its origin                                       | Consent is the starting point                        |
| 5   | Flags                       | Farmers         | Rule, severity, a message without personal details, and staff's written explanation                                                                                                                                            | Help staff review possible errors and fraud                       | Confirm                                              |
| 6   | Staff accounts and devices  | Staff           | Name, role, email, hashed password or PIN, phone label, sign-in times and lockouts                                                                                                                                             | Control access                                                    | Confirm, including how staff are told                |
| 7   | Events and audit log        | Everyone        | Record and user IDs, device IDs, times, HMACs, hashes, and event details such as collection points                                                                                                                             | Show who changed what, and make tampering detectable later        | Confirm, including for records kept after withdrawal |
| 8   | Field app on clerks' phones | Farmers         | Names, member numbers, consent status, plot areas and statuses, and the clerk's own unsent records, including exact locations                                                                                                  | Let clerks work without a connection                              | Same as activities 1 to 4                            |
| 9   | SMS receipts                | Farmers         | Phone number, preferred language, and the receipt: cooperative, date, crop, weight, grade and receipt code                                                                                                                     | Tell farmers what was recorded, so they can dispute it            | Confirm                                              |
| 10  | USSD menu                   | Farmers         | Phone number, member number, and what the menu shows: deliveries, season totals, consent, and reported deliveries                                                                                                              | Let farmers check and dispute their records, and withdraw consent | Confirm                                              |
| 11  | Lots and EPCIS export       | Farmers         | Delivery and plot IDs in lot histories, but no names, contact details or locations                                                                                                                                             | Trace a lot back to its deliveries                                | Confirm                                              |
| 12  | Public verification         | Everyone        | Event payloads: HMACs instead of personal fields, record IDs, times, and details such as weights, grades and collection points                                                                                                 | Let anyone check a record against Hedera, without an account      | Confirm                                              |
| 13  | Anomaly scoring             | Farmers, clerks | Numbers about each delivery: weight compared with the farmer's and the collection point's usual, weight per hectare, hour, and how many deliveries the clerk had recorded that day. The score, the model's reasons and version | Find unusual deliveries for staff to check                        | Confirm                                              |
| 14  | Quality tests               | Farmers, staff  | The test, its result and time, the delivery or lot, and which staff member did it                                                                                                                                              | Record quality, and keep immature macadamia out of kernel lots    | Confirm                                              |
| 15  | Payments                    | Farmers, staff  | Amount, M-Pesa receipt code, time, the deliveries paid for, which manager recorded it, and M-Pesa's confirmation without names                                                                                                 | Show that farmers were paid for their deliveries                  | Confirm                                              |
| 16  | M-Pesa statement import     | Farmers         | The statement as uploaded, including payees' names and phone numbers. Only read in memory, never stored                                                                                                                        | Record payments without typing them                               | Confirm                                              |
| 17  | Dashboard sign-in           | Staff           | Session cookies holding the API's tokens                                                                                                                                                                                       | Let staff use the web dashboard                                   | Confirm                                              |

National ID and gender are optional. **Before the pilot, decide whether each is needed at all.** If not, don't collect it. Location data could reveal where a family lives, so treat it as sensitive even if the law doesn't class it that way.

Each flag only says that a record needs checking. It isn't proof that anyone did something wrong. A mocked location is the only problem that blocks something automatically: deliveries can't be linked to that plot. Staff need a fair process to review and correct flags. Since Milestone 3, they can explain or resolve a flag through the API, and must write why. A high flag on a lot stops it from being closed or dispatched until then. A farmer can also flag one of their deliveries by USSD. Since Milestone 7, the web dashboard has screens for this.

## SMS and USSD

Both go through Africa's Talking, a company in Kenya, which is therefore a **processor** of farmers' phone numbers and of what the messages say. `TODO(confirm-with-partner)`: sign a data processing agreement with Africa's Talking, and check where it stores and sends data.

- **What Africa's Talking receives:** each receipt's phone number and text, and every USSD session's phone number and key presses, including member numbers. It sends back delivery reports.
- **Receipts:** only sent while the farmer's consent is active. They include the cooperative's name, but not the farmer's name. Withdrawing consent cancels unsent receipts. The text is stored in `sms_message`, so it can be shown if a farmer disputes it. The phone number isn't stored there: the worker decrypts it from the farmer record when it sends.
- **Anyone holding the phone** can read receipts and use the USSD menu after entering the member number. Member numbers aren't secret, so this protects as much as the phone's own lock does. Several farmers can share a phone, for example in a family. The menu never shows names. `TODO(confirm-with-partner)`: decide whether this is acceptable, or whether farmers need a PIN.
- **Member numbers** are matched by their digits only, because USSD keypads can't type letters. If two farmers on one phone have the same digits, neither can use the menu. `TODO(confirm-with-partner)`: check that each cooperative's member numbers work this way.
- **Withdrawing consent by USSD** is recorded with the channel `ussd`, without a staff member.
- **Callbacks:** Africa's Talking doesn't sign its callbacks. Their addresses contain a secret, and logs hide it.

## Automated scoring

Since Milestone 5, a model scores every delivery for how unusual it is ([anomaly-model.md](anomaly-model.md)).

- **What it gets:** numbers about the delivery, worked out by the API, such as the weight compared with the farmer's usual. Not who the farmer or clerk is. The ML service doesn't keep anything.
- **What it does with them:** a high score raises a medium flag that asks staff to check the delivery. It never blocks or changes anything, and staff explain or resolve each flag with a written reason. A flag isn't proof that anyone did something wrong.
- **It can be wrong.** It's only trained on made-up data so far, and on that it flagged about 1% of ordinary deliveries.
- `TODO(confirm-with-partner)`: confirm with the adviser that flags reviewed by staff aren't decisions made only by automated means, and how farmers are told that deliveries are scored.

## Deforestation risk checks

Since Milestone 6, a cooperative manager or an auditor can check plots' deforestation risk with Whisp ([compliance.md](compliance.md)).

- **What is sent:** the API sends the ML service each plot's ID, crop and exact geometry, rounded to 6 decimal places. Never the farmer's name or any other detail.
- **Google Earth Engine:** with `WHISP_MODE=package`, the ML service sends the geometries to Google Earth Engine, a Google service, to run Whisp. They leave Kenya. `TODO(confirm-with-partner)`: agree this with the cooperatives and the adviser before using real plots. Whisp's "local" mode, which downloads map data instead and adds decoy shapes, would send less. The test mode, `mock`, sends nothing anywhere.
- **What is kept:** the result, the risk level, the checked geometry, the salt and the signed verdict, in `compliance_check`.
- **What is public:** each check is an event with the plot ID, risk level and signed verdict. Its geometry hash is salted, and the salt isn't in the event, so the event says nothing about where the plot is.
- **What it means:** a risk level is one input to the importer's due diligence, not a decision about the farmer. A "high risk" or "more information needed" result raises a flag for staff to check. It never blocks anything.

## EUDR exports and evidence packs

Since Milestone 6, a lot's plots can be exported as an EUDR GeoJSON file, alone or in an evidence pack ([compliance.md](compliance.md#the-evidence-pack)).

- **What's in them:** each plot's exact location, area, capture method and GPS accuracy, the lot's deliveries (with plot IDs, weights and dates), risk checks, flags with their explanations, and record IDs. No names, phone numbers, national IDs or member numbers.
- **Who can get them:** admins, auditors of an organisation the lot is shared with (such as the importer it was sent to), and a cooperative's manager when every plot is their cooperative's. This is how exact locations reach importers, as SPEC section 6 allows. Processors and exporters can't.
- **After that:** the importer sends the GeoJSON to the EU's information system with its due diligence statement. What happens there is the importer's responsibility.

## Payments

Since Milestone 7, managers record payments to farmers, by hand or from the cooperative's M-Pesa statement ([payments.md](payments.md)). The platform never moves money.

- **The statement** contains names and phone numbers of everyone the cooperative paid. The import reads it in memory, finds farmers by the HMAC of the phone number, and keeps only the receipt code, amount, time and matched deliveries. Names are never stored, logged or returned. The uploaded file isn't kept.
- **Safaricom (Daraja)** receives receipt codes, when Daraja is set up, so M-Pesa can confirm each payment. Its answer contains the payer's and payee's names, which are dropped before it's stored.
- **Events** have an HMAC of the receipt code, not the code itself.
- **SMS:** the farmer gets the amount, date, receipt code and deliveries, through Africa's Talking, as for receipts.
- `TODO(confirm-with-partner)`: who at the cooperative may import statements, and how long payment records are kept.

## Public verification

Since Milestone 4, anyone can check a record against Hedera without an account (SPEC section 7.3). The browser must hash a record's exact payload, so `GET /verify` and the public web pages return payloads in full ([verification.md](verification.md)).

- **What they show:** payloads have HMACs instead of names, phone numbers, national IDs, member numbers, emails, exact locations and flag explanations. Gender isn't in them. They do show record IDs (such as a delivery's farmer and plot), times, and details such as weights, grades and collection points.
- **Who can see them:** anyone with an event ID or a lot code. A lot's history shows every delivery in it, and the QR origin page shows the region, cooperatives, harvest dates and processing steps, but no delivery details.
- **Risk:** `grade` and `collectionPoint` are free text, so a clerk could type a name there. Someone local might also link a delivery's time and weight to the farmer who brought it. `TODO(confirm-with-partner)`: decide whether this is acceptable, or use fixed lists for collection points.
- **On Hedera:** only each batch's Merkle root, size, ID and time range. These can't be removed, but they can't be turned back into records.

## Data on clerks' phones

The field app keeps a copy of its cooperative's farmer list on each clerk's phone, so clerks can work offline.

- **What's stored:**
  - Names, member numbers and consent status for every farmer in the cooperative.
  - Plot areas and statuses, but not exact locations.
  - Whatever the clerk records that isn't sent yet, including exact locations, phone numbers and national IDs.
- **Removed after sending:** once a record is sent, the phone deletes the request's contents. It keeps only what the lists above describe.
- **Encryption:** the phone's database is encrypted with SQLCipher. The key is kept in the Android Keystore. The app won't run on a build without SQLCipher.
- **Backups:** Android backups are off for the app, so nothing goes to cloud backups.
- **Location:** only used while the app is open, and never in the background.
- **Lost or stolen phone:** a manager revokes it with `POST /devices/:id/revoke`. That ends its sessions straight away. The data stays encrypted on the phone, but anyone who can unlock the phone and open the app might still see the farmer list. `TODO(confirm-with-partner)`: decide whether phones need a screen lock, and how long the app keeps the list without syncing.
- **Uninstalling** the app deletes its database and keys.

## Who can see the data

| Data                                                 | Who can see it through the API                                                                                                         |
| ---------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| Farmers, consent, plots, exact locations, deliveries | Clerks and managers in that cooperative, and all admins                                                                                |
| Anomaly scores and quality tests on deliveries       | Clerks and managers in that cooperative, and all admins. Quality tests on a lot: organisations that made, held or received it          |
| Staff accounts and registered phones                 | Managers in that organisation, and all admins                                                                                          |
| Deforestation risk checks                            | Clerks and managers in the plot's cooperative, and all admins. Also in evidence packs                                                  |
| EUDR GeoJSON files and evidence packs                | Admins, auditors of organisations a lot is shared with, and cooperative managers whose cooperative owns every plot in it               |
| Lots, flags and EPCIS histories                      | Organisations that made, held or received the lot, and all admins. They contain record IDs but no names, contact details or locations  |
| A farmer's own deliveries and consent                | The farmer, by USSD, from a phone registered to them                                                                                   |
| Event payloads, with their proofs                    | Anyone with an event ID or a lot code, through `GET /verify` and the public web pages. See [Public verification](#public-verification) |
| Audit log and consent text                           | Nobody. There are no endpoints for these yet                                                                                           |

- **Other roles:** processors and exporters only see lots, not farmers or locations. Auditors see lots shared with their organisation, and can download their plots' locations in the EUDR export and evidence pack (see [EUDR exports and evidence packs](#eudr-exports-and-evidence-packs)).
- **Other cooperatives:** the API returns the same "not found" error for another cooperative's record as for one that doesn't exist. A duplicate or overlap flag may come from a record in another cooperative. It doesn't name the record or cooperative, but it does show that a match exists somewhere. Partners must agree to this before the pilot.
- **Database access:** anyone with direct access to the database can read everything that isn't encrypted or hashed, including exact locations.
- **Other companies:** since Milestone 3, Africa's Talking receives phone numbers and message contents (see [SMS and USSD](#sms-and-ussd)). Since Milestone 4, Hedera receives Merkle roots and non-personal batch details, which stay public for good. Nothing personal goes to Hedera or any other blockchain. `TODO(confirm-with-partner)`: choose where the data is hosted and who hosts it. Check the rules on sending data outside Kenya, including for backups. Since Milestone 7, Safaricom receives M-Pesa receipt codes when Daraja is set up (see [Payments](#payments)). Since Milestone 6, Google Earth Engine can receive plot geometries (see [Deforestation risk checks](#deforestation-risk-checks)).

## Security measures

- Farmers' names, phone numbers and national IDs are encrypted with AES-256-GCM. Each value stores its key ID.
- Personal details in events are replaced by HMACs or left out. **HMACs aren't anonymous.** Anyone with the secret can check whether a value matches, and record IDs still link events together. Events may still be personal data.
- Passwords and PINs are hashed with Argon2id. Refresh tokens and phone secrets are stored as SHA-256 hashes.
- Every request checks the user's role and organisation. Five wrong passwords or PINs lock the account for 15 minutes.
- The API has rate limits, security headers, a list of websites allowed to use it, and strict input checks. It tells browsers not to store responses. It doesn't log request bodies or sign-in tokens, but its logs do include client IP addresses.
- The database won't save a plot or delivery for a farmer without active consent. The audit log, events and consent text are protected from changes, except by the database owner.

Before the pilot, add encrypted connections (HTTPS and database TLS), encrypted disks and backups, secure key storage, a separate database account with fewer permissions, and a process for handling data breaches. Plot locations aren't encrypted by the API because PostGIS needs to read them, so disk encryption matters most for them.

## Farmers' rights

| Request            | What the system does now                                                                                                                                                                                                   | Still needed                                                                                             |
| ------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| Withdraw consent   | Staff record it when a farmer asks, or the farmer does it by USSD. New plots and deliveries are refused straight away, and unsent SMS are cancelled. Existing records are kept, and the withdrawal is recorded as an event | Confirm which records can be kept and for how long                                                       |
| See their data     | Staff can look up a farmer's details, consent, flags, plots and deliveries using separate endpoints. Farmers can see their last 5 deliveries, season total and consent by USSD, and get an SMS for each delivery           | One copy to give the farmer, steps for confirming their identity, and a deadline for replying            |
| Correct their data | Staff can correct a farmer's details, even after consent is withdrawn. Each change is added to the audit log. Plots and deliveries can't be corrected, but a farmer can flag a wrong delivery by USSD                      | Plot and delivery corrections that keep the original record                                              |
| Delete their data  | Not available. Anchored Merkle roots can't be removed from Hedera, but they contain nothing personal                                                                                                                       | `TODO(confirm-with-partner)`: decide what must be deleted, what can be kept and how to keep events valid |
| Copy or move data  | Not available                                                                                                                                                                                                              | Cooperative data export in CSV and GeoJSON (SPEC section 6)                                              |
| Object or complain | Not available in the system                                                                                                                                                                                                | `TODO(confirm-with-partner)`: a process, including how to complain to the regulator                      |

Staff have similar rights. The system can deactivate staff accounts, but staff can't change their own details, password or PIN yet.

## How long data is kept

`TODO(confirm-with-partner)`: **nothing is deleted automatically, and no retention periods have been set.** Decide them for each activity above, plus logs and backups, before collecting real data. Include records kept after consent is withdrawn. Expired sign-in sessions are also kept for now.

## Before using real farmer data

- [ ] Confirm who is responsible, the lawful basis for each activity, and any registration or impact assessment.
- [ ] Add approved English and Swahili consent text as new versions. `draft-0-en` is only a placeholder. Add a way to record which language was explained and how people who can't read agree.
- [ ] Decide whether national ID and gender are needed, and get partners to agree to the checks between cooperatives.
- [ ] Decide what's kept and for how long, and what happens after consent is withdrawn. This includes records captured offline before the withdrawal and uploaded after it.
- [ ] Choose hosting and complete the security work above. Test restoring both backups and encryption keys.
- [ ] Write the steps for farmer and staff requests, complaints and data breaches.
- [ ] Confirm every placeholder setting.
- [ ] Sign a data processing agreement with Africa's Talking, and have a native speaker check the Swahili SMS and USSD text.
- [ ] Confirm what public verification may show, including delivery times, weights, grades and collection points.
- [ ] Confirm the automated scoring with the adviser, retrain the model on pilot data, and choose its flag threshold.
