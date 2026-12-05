import type { RecordQualityTestInput } from '@asili-trace/shared';
import { v7 as uuidv7 } from 'uuid';
import type { Actor } from './auth/access.js';
import { recordChange, type ChangeSource } from './changes.js';
import type { Tx } from './db.js';
import { forbidden, notFound, unprocessable } from './errors.js';
import { raiseFlags } from './flags.js';
import { Prisma, type QualityTest } from './generated/prisma/client.js';
import { heldLot } from './lots.js';
import { pastTime } from './routes/common.js';
import { loadSettings } from './settings.js';

// Quality tests (SPEC section 5) and the maturity rule (SPEC section 7.4, rule 7): a macadamia
// delivery or lot that fails a maturity test is flagged. requireMaturityCleared in lots.ts keeps it
// out of kernel lots until a manager explains or resolves the flag, which needs a written reason.

export type TestedEntity = { readonly type: 'delivery' | 'lot'; readonly id: string };

interface PassMark {
  readonly unit: string;
  readonly min?: number | undefined;
  readonly max?: number | undefined;
}

/** A pass mark as event data. Event numbers must be whole, so limits are strings. */
const markData = (mark: PassMark) => ({
  unit: mark.unit,
  ...(mark.min !== undefined ? { min: String(mark.min) } : {}),
  ...(mark.max !== undefined ? { max: String(mark.max) } : {}),
});

/** A pass mark as stored with the test. */
const markJson = (mark: PassMark) => ({
  unit: mark.unit,
  ...(mark.min !== undefined ? { min: mark.min } : {}),
  ...(mark.max !== undefined ? { max: mark.max } : {}),
});

const describe = (mark: PassMark) =>
  [
    mark.min !== undefined ? `at least ${mark.min} ${mark.unit}` : null,
    mark.max !== undefined ? `at most ${mark.max} ${mark.unit}` : null,
  ]
    .filter(Boolean)
    .join(' and ');

/** What the API returns for a test. */
export function qualityTestResponse(test: QualityTest) {
  return { ...test, value: test.value.toFixed(3) };
}

/** The delivery or lot, if the user's organisation may test it, with its crop and organisation. */
async function testedRecord(tx: Tx, actor: Actor, entity: TestedEntity) {
  if (!actor.organisationId) throw forbidden();
  if (entity.type === 'lot') {
    const lot = await heldLot(tx, actor, entity.id);
    return { crop: lot.crop, organisationId: lot.holderOrganisationId };
  }
  const delivery = await tx.delivery.findFirst({
    where: { id: entity.id, farmer: { cooperativeId: actor.organisationId } },
    select: { crop: true },
  });
  if (!delivery) throw notFound();
  return { crop: delivery.crop, organisationId: actor.organisationId };
}

export async function recordQualityTest(
  tx: Tx,
  actor: Actor,
  source: ChangeSource,
  entity: TestedEntity,
  input: RecordQualityTestInput,
): Promise<QualityTest> {
  const { crop, organisationId } = await testedRecord(tx, actor, entity);
  const { 'quality.pass_marks': passMarks } = await loadSettings(tx, ['quality.pass_marks']);
  const mark = passMarks[crop]?.[input.type];
  const value = new Prisma.Decimal(input.value);

  let passed: boolean;
  if (mark) {
    if (input.unit.trim() !== mark.unit) {
      throw unprocessable('wrong_unit', `This test is measured in ${mark.unit}`);
    }
    if (input.passed !== undefined) {
      throw unprocessable('passed_is_decided', 'The pass mark decides whether this test passed');
    }
    passed =
      (mark.min === undefined || value.gte(mark.min)) &&
      (mark.max === undefined || value.lte(mark.max));
  } else {
    if (input.passed === undefined) {
      throw unprocessable('passed_required', 'Say whether the test passed: it has no pass mark');
    }
    passed = input.passed;
  }

  const test = await tx.qualityTest.create({
    data: {
      id: input.id ?? uuidv7(),
      organisationId,
      deliveryId: entity.type === 'delivery' ? entity.id : null,
      lotId: entity.type === 'lot' ? entity.id : null,
      type: input.type,
      value: value.toFixed(3),
      unit: input.unit.trim(),
      passed,
      passMark: mark ? markJson(mark) : Prisma.DbNull,
      testedAt: pastTime(input.testedAt, 'testedAt'),
      testerId: actor.userId,
    },
  });
  await recordChange(tx, source, {
    action: 'quality_test.recorded',
    entity: { type: 'quality_test', id: test.id },
    organisationId,
    after: {
      tested: { type: entity.type, id: entity.id },
      type: test.type,
      value: test.value.toFixed(3),
      unit: test.unit,
      passed,
      passMark: mark ? markData(mark) : null,
      testedAt: test.testedAt.toISOString(),
    },
  });

  if (crop === 'macadamia' && input.type === 'maturity_float' && !passed) {
    await raiseFlags(tx, source, entity, organisationId, [
      {
        rule: 'maturity_failed',
        severity: 'high',
        message: mark
          ? `Maturity test failed: ${test.value.toFixed(3)} ${test.unit}, and the pass mark is ${describe(mark)}`
          : 'Maturity test failed, according to the tester',
      },
    ]);
  }
  return test;
}

/** A delivery's or lot's tests, oldest first. */
export function qualityTestsOf(tx: Tx, entity: TestedEntity) {
  return tx.qualityTest.findMany({
    where: entity.type === 'delivery' ? { deliveryId: entity.id } : { lotId: entity.id },
    orderBy: [{ testedAt: 'asc' }, { id: 'asc' }],
  });
}
