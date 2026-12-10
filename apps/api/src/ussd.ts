import type { Crop, Language } from '@asili-trace/shared';
import { withdrawConsent } from './consent.js';
import type { Db } from './db.js';
import { raiseFlags } from './flags.js';
import type { Privacy } from './privacy.js';
import { nairobiDay, seasonStart } from './rules.js';
import { loadSettings } from './settings.js';
import { kesText } from './sms.js';

// The farmer's USSD menu (SPEC section 7.8). Africa's Talking sends every key press with all the
// earlier ones, joined by "*". The reply starts with CON to continue or END to finish. Its docs say
// to avoid special characters, so replies are plain ASCII.
//
// TODO(confirm-with-partner): the Swahili wording needs checking by a native speaker.

const text = {
  en: {
    menu: 'CON Asili Trace\n1. Last 5 deliveries\n2. Season total\n3. Last payment\n4. Report a wrong record\n5. Consent',
    noDeliveries: 'END No deliveries yet.',
    lastDeliveries: 'Last deliveries:',
    seasonTotal: 'This season:',
    noPayment: 'END No payments recorded yet.',
    lastPayment: (amount: string, date: string, receipt: string, deliveries: number) =>
      `END Last payment: KES ${amount} on ${date}.
M-Pesa ${receipt}
For ${deliveries} deliveries.`,
    askReceipt: 'CON Enter the receipt code from your SMS',
    reported: 'END Thank you. Your cooperative will check this delivery.',
    alreadyReported: 'END This delivery has already been reported.',
    unknownReceipt: 'END That receipt code was not found.',
    consentGiven: (date: string) => `CON Consent given on ${date}.\n1. Withdraw consent\n0. Exit`,
    noConsent: 'END You have no active consent. Ask your cooperative to record it again.',
    confirmWithdraw:
      'CON Withdraw consent? Your cooperative will stop recording new deliveries and plots for you.\n1. Yes\n2. No',
    withdrawn: 'END Your consent is withdrawn. Records already made are kept.',
    unchanged: 'END Nothing was changed.',
    invalid: 'END Invalid choice.',
    crop: { coffee: 'Coffee', macadamia: 'Macadamia' } satisfies Record<Crop, string>,
  },
  sw: {
    menu: 'CON Asili Trace\n1. Mavuno 5 ya mwisho\n2. Jumla ya msimu\n3. Malipo ya mwisho\n4. Ripoti kosa\n5. Ridhaa',
    noDeliveries: 'END Bado hakuna mavuno.',
    lastDeliveries: 'Mavuno ya mwisho:',
    seasonTotal: 'Msimu huu:',
    noPayment: 'END Bado hakuna malipo yaliyorekodiwa.',
    lastPayment: (amount: string, date: string, receipt: string, deliveries: number) =>
      `END Malipo ya mwisho: KES ${amount} tarehe ${date}.
M-Pesa ${receipt}
Mavuno ${deliveries}.`,
    askReceipt: 'CON Weka namba ya risiti kutoka kwenye SMS yako',
    reported: 'END Asante. Chama chako kitaangalia mavuno haya.',
    alreadyReported: 'END Mavuno haya yameshaporipotiwa.',
    unknownReceipt: 'END Namba hiyo ya risiti haikupatikana.',
    consentGiven: (date: string) => `CON Ridhaa ilitolewa ${date}.\n1. Ondoa ridhaa\n0. Toka`,
    noConsent: 'END Huna ridhaa inayotumika. Omba chama chako kuirekodi tena.',
    confirmWithdraw:
      'CON Ondoa ridhaa? Chama chako kitaacha kurekodi mavuno na mashamba mapya kwako.\n1. Ndiyo\n2. Hapana',
    withdrawn: 'END Ridhaa yako imeondolewa. Rekodi zilizopo zitahifadhiwa.',
    unchanged: 'END Hakuna kilichobadilishwa.',
    invalid: 'END Chaguo si sahihi.',
    crop: { coffee: 'Kahawa', macadamia: 'Makadamia' } satisfies Record<Crop, string>,
  },
} satisfies Record<Language, unknown>;

// Before we know who the farmer is, ask in both languages.
const ASK_MEMBER_NUMBER = 'CON Asili Trace\nEnter your member number\nWeka namba yako ya uanachama';
const NOT_FOUND =
  'END Member number not found for this phone.\nNamba ya uanachama haikupatikana kwa simu hii.';

export interface UssdRequest {
  readonly sessionId: string;
  readonly phoneNumber: string;
  readonly text: string;
}

/** Only the digits, because farmers can only type digits on a USSD keypad. */
const digits = (value: string) => value.replace(/\D/g, '');

const shortDate = (date: Date) => nairobiDay(date).slice(5).split('-').reverse().join('/');
const longDate = (date: Date) => nairobiDay(date).split('-').reverse().join('/');
const shortWeight = (weightKg: string) => weightKg.replace(/\.?0+$/, '');

/**
 * Finds the farmer by the HMAC of the phone number, then confirms them with the digits of their
 * member number. Several farmers can share a phone, for example in one family.
 */
async function findFarmer(db: Db, privacy: Privacy, phoneNumber: string, memberNumber: string) {
  const wanted = digits(memberNumber);
  if (!wanted || !/^\+\d{9,15}$/.test(phoneNumber)) return null;
  const candidates = await db.farmer.findMany({
    where: { phoneHmac: privacy.hmac(phoneNumber) },
    include: { cooperative: { select: { county: true } } },
  });
  const matches = candidates.filter((farmer) => digits(farmer.memberNumber) === wanted);
  // If two farmers on one phone have the same digits, it's safer to show neither.
  return matches.length === 1 ? (matches[0] ?? null) : null;
}

export async function handleUssd(db: Db, privacy: Privacy, request: UssdRequest): Promise<string> {
  const parts = request.text === '' ? [] : request.text.split('*');
  const [memberNumber, ...path] = parts;
  if (memberNumber === undefined) return ASK_MEMBER_NUMBER;

  const farmer = await findFarmer(db, privacy, request.phoneNumber, memberNumber);
  if (!farmer) return NOT_FOUND;
  const t = text[farmer.preferredLanguage];
  const source = { userId: null, deviceId: null, requestId: `ussd:${request.sessionId}` };
  const [choice, ...rest] = path;

  switch (choice) {
    case undefined:
      return t.menu;

    case '1': {
      const deliveries = await db.delivery.findMany({
        where: { farmerId: farmer.id },
        orderBy: { deliveredAt: 'desc' },
        take: 5,
      });
      if (deliveries.length === 0) return t.noDeliveries;
      const lines = deliveries.map(
        (d) =>
          `${shortDate(d.deliveredAt)} ${t.crop[d.crop]} ${shortWeight(d.weightKg.toFixed(3))}kg ${d.grade.slice(0, 8)} #${d.receiptCode}`,
      );
      return `END ${t.lastDeliveries}\n${lines.join('\n')}`;
    }

    case '2': {
      const { 'season.start': starts } = await loadSettings(db, ['season.start']);
      const lines: string[] = [];
      for (const crop of ['coffee', 'macadamia'] as const) {
        const start = starts[crop];
        if (!start) continue;
        const since = seasonStart(new Date(), start);
        const total = await db.delivery.aggregate({
          where: { farmerId: farmer.id, crop, deliveredAt: { gte: since } },
          _sum: { weightKg: true },
        });
        const kg = total._sum.weightKg;
        if (kg && kg.gt(0)) lines.push(`${t.crop[crop]}: ${shortWeight(kg.toFixed(3))}kg`);
      }
      return lines.length === 0 ? t.noDeliveries : `END ${t.seasonTotal}\n${lines.join('\n')}`;
    }

    case '3': {
      const payment = await db.payment.findFirst({
        where: { farmerId: farmer.id },
        orderBy: [{ paidAt: 'desc' }, { id: 'desc' }],
        include: { _count: { select: { deliveries: true } } },
      });
      if (!payment) return t.noPayment;
      return t.lastPayment(
        kesText(payment.amountKesCents),
        longDate(payment.paidAt),
        payment.mpesaReceiptCode,
        payment._count.deliveries,
      );
    }

    case '4': {
      const [code] = rest;
      if (code === undefined) return t.askReceipt;
      const delivery = await db.delivery.findFirst({
        where: { farmerId: farmer.id, receiptCode: digits(code) },
      });
      if (!delivery) return t.unknownReceipt;
      return db.$transaction(async (tx) => {
        const existing = await tx.flag.count({
          where: { entityType: 'delivery', entityId: delivery.id, rule: 'farmer_dispute' },
        });
        if (existing > 0) return t.alreadyReported;
        await raiseFlags(tx, source, { type: 'delivery', id: delivery.id }, farmer.cooperativeId, [
          {
            rule: 'farmer_dispute',
            severity: 'medium',
            message: 'The farmer reported this delivery as wrong, by USSD',
          },
        ]);
        return t.reported;
      });
    }

    case '5': {
      const active = await db.consent.findFirst({
        where: { farmerId: farmer.id, withdrawnAt: null },
      });
      if (!active) return t.noConsent;
      const [action, confirm] = rest;
      if (action === undefined) return t.consentGiven(longDate(active.givenAt));
      if (action === '0') return t.unchanged;
      if (action !== '1') return t.invalid;
      if (confirm === undefined) return t.confirmWithdraw;
      if (confirm !== '1') return t.unchanged;
      await db.$transaction((tx) => withdrawConsent(tx, source, farmer, 'ussd'));
      return t.withdrawn;
    }

    default:
      return t.invalid;
  }
}
