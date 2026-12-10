# Payments

Since Milestone 7, cooperative managers record payments to farmers, with the M-Pesa receipt code as proof (SPEC section 7.9). **The platform never moves money.** It records payments made in M-Pesa, matches them to the deliveries they paid for, texts the farmer, and can ask M-Pesa to confirm each one.

## Recording payments

There are two ways, both on the dashboard's Payments page or through the API:

- **One at a time** (`POST /payments`): the farmer, the amount in shillings, the M-Pesa receipt code, when it was paid, and optionally the deliveries it was for.
- **From the M-Pesa statement** (`POST /payments/import`): the cooperative's statement, exported as CSV from the M-Pesa business portal. The dashboard checks the file first and shows what would happen to each row (`"preview": true`), then records it.

A receipt code can only be recorded once, so importing the same statement again is safe. Payments can't be changed or deleted afterwards (a database trigger refuses it). Only their M-Pesa check can change. A mistake is explained on a flag.

## Matching payments to deliveries

Each payment is matched to deliveries of the farmer's that haven't been paid yet:

1. **Chosen:** the deliveries the manager picked.
2. **Receipt codes:** delivery receipt codes (the 8 digits in each delivery SMS) found in the statement's A/C No. or Details.
3. **Up to the payment:** otherwise, every unpaid delivery up to the payment's time.

A delivery is only ever matched to one payment. If no delivery can be matched, the payment is still recorded, with a medium `payment_unmatched` flag for a manager to check.

`TODO(confirm-with-partner)`: how the cooperative actually pays. Rule 3 suits one payment for everything delivered so far. Advances or part payments should carry delivery receipt codes in the account reference.

## The statement

Safaricom doesn't publish the CSV format. The import uses the column names that several reconciliation tools agree on: Receipt No., Completion Time, Details, Transaction Status, Paid In, Withdrawn, Other Party Info and A/C No. It also:

- matches headers loosely;
- skips lines before the header row;
- reads times as Kenya time.

For each row:

- **Payments only:** only completed payments out of the account (Withdrawn) are used.
- **Farmer:** found by the phone number in Other Party Info, through its HMAC, among the cooperative's farmers. If several farmers share the phone, A/C No. must hold the member number.
- **Skipped rows:** a row is skipped, with the reason and its line number, if:
  - the number is hidden (such as `2547******01`);
  - no farmer has it;
  - the time can't be read.
- **Names:** names in the statement are never stored or returned.

`TODO(confirm-with-partner)`: check the import against an anonymised export from the pilot cooperative.

## Payment SMS and USSD

When a payment is recorded, the farmer gets an SMS in their language with:

- the amount and date;
- the M-Pesa receipt code;
- how many deliveries it covered, and their weight;
- the USSD code to dial with questions.

It fits in one SMS (160 GSM-7 characters), and the tests check both languages with the largest values. As with delivery receipts, there's no SMS without a phone number, active consent and `AT_USSD_CODE`.

USSD option 3, "Last payment", shows the amount, date, receipt code and number of deliveries.

## Checking payments with M-Pesa (Daraja)

With Daraja set up, a worker asks M-Pesa about each new payment. It uses Daraja's [Transaction Status API](https://developer.safaricom.co.ke/apis/TransactionStatus), which can only read. It follows Safaricom's documentation:

1. Get an access token from the [Authorization API](https://developer.safaricom.co.ke/apis/Authorization) with the consumer key and secret.
2. Send `TransactionStatusQuery` with the receipt code as `TransactionID`, the short code as `PartyA` (identifier type 4), and the result and timeout addresses.
3. Daraja answers later, by posting to the result address. The payment is **verified** only if:
   - the result code is 0;
   - the status is Completed;
   - the receipt and the amount match.

   Otherwise it **fails**, with a high `payment_not_verified` flag.

| Status       | Meaning                                                              |
| ------------ | -------------------------------------------------------------------- |
| `unverified` | Not checked: Daraja isn't set up, or hasn't been asked yet           |
| `pending`    | Asked, waiting for Daraja's answer                                   |
| `verified`   | M-Pesa confirmed the receipt and amount                              |
| `failed`     | M-Pesa says it didn't complete, or has a different amount or receipt |

The worker asks up to 3 times, an hour apart. Daraja's answer is kept without the names it contains (`DebitPartyName` and `CreditPartyName`). Each result is a `payment.verified` event.

### Setting it up

All of these settings are needed. The API refuses to start with only some of them.

| Setting                     | What it is                                                                                                    |
| --------------------------- | ------------------------------------------------------------------------------------------------------------- |
| `MPESA_ENV`                 | `sandbox` (the default) or `production`                                                                       |
| `MPESA_CONSUMER_KEY`        | From your app on Daraja's "My Apps" page                                                                      |
| `MPESA_CONSUMER_SECRET`     | The same                                                                                                      |
| `MPESA_SHORTCODE`           | The paybill or B2C short code the cooperative pays from                                                       |
| `MPESA_INITIATOR_NAME`      | An API operator with the "Transaction Status query ORG API" role, created on the M-Pesa business portal       |
| `MPESA_SECURITY_CREDENTIAL` | The operator's password, encrypted with M-Pesa's certificate. Daraja's portal makes it                        |
| `MPESA_CALLBACK_URL`        | This API's public https address. Daraja posts answers to `/webhooks/mpesa/<secret>/transaction-status/result` |
| `MPESA_CALLBACK_SECRET`     | 32 random bytes, base64, such as from `openssl rand -base64 32`. Daraja doesn't sign its callbacks            |

The callback address must be reachable from the internet. On a developer's computer, that needs a tunnel, so the API's tests use a stand-in for Daraja.

**Not tested against Daraja yet.** The requests match Safaricom's documentation, and the unit tests check them field by field. A sandbox check needs a Daraja account and a public callback address.

## Endpoints

| Endpoint                                                                   | Who                                    |
| -------------------------------------------------------------------------- | -------------------------------------- |
| `POST /payments`, `POST /payments/import`                                  | The farmer's cooperative manager       |
| `GET /payments`, `/payments/:id`, `/farmers/:id/payments`                  | The cooperative's manager, and admins  |
| `POST /webhooks/mpesa/:secret/transaction-status/result` and `.../timeout` | Daraja, with the secret in the address |
