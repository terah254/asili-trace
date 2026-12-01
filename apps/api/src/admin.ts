import { passwordLoginSchema, passwordSchema } from '@asili-trace/shared';
import { v7 as uuidv7 } from 'uuid';
import { hashSecret } from './auth/secrets.js';
import { recordChange } from './changes.js';
import { lockForCheck, type Db } from './db.js';
import type { Privacy } from './privacy.js';
import { userSnapshot } from './routes/users.js';

/**
 * Creates an admin, but only if no admin is active. This sets up a new system, or gets access back
 * if every admin has been deactivated. It can't be used to add another admin.
 */
export async function createFirstAdmin(
  db: Db,
  privacy: Privacy,
  input: { email: string; password: string; name: string },
): Promise<string> {
  const email = passwordLoginSchema.shape.email.parse(input.email);
  const passwordHash = await hashSecret(passwordSchema.parse(input.password));

  return db.$transaction(async (tx) => {
    await lockForCheck(tx, 'admins');
    if ((await tx.user.count({ where: { role: 'admin', active: true } })) > 0) {
      throw new Error('There is already an active admin');
    }
    const user = await tx.user.create({
      data: { id: uuidv7(), role: 'admin', name: input.name, email, passwordHash },
    });
    await recordChange(
      tx,
      { userId: null, deviceId: null, requestId: null },
      {
        action: 'user.created',
        entity: { type: 'user', id: user.id },
        organisationId: null,
        after: userSnapshot(privacy, user),
      },
    );
    return user.id;
  });
}
