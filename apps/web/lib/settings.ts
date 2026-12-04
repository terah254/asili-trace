import {
  hederaEntityId,
  hederaNetworks,
  PUBLIC_MIRROR_URLS,
  type HederaNetwork,
} from '@asili-trace/shared';

/** What the browser verifier needs. It comes from this site's settings, never from our API. */
export interface VerifierConfig {
  readonly network: HederaNetwork;
  /** The account that pays for our anchor messages. Null if this site hasn't been told it. */
  readonly publisherAccountId: string | null;
  /** A mirror node the browser can reach. */
  readonly mirrorUrl: string;
}

/**
 * Reads the same HEDERA_* settings as the API. Call it on the server at request time (after
 * `connection()`), so a Docker image can be configured without rebuilding it.
 */
export function verifierConfig(
  env: Record<string, string | undefined> = process.env,
): VerifierConfig {
  const network = hederaNetworks.find((name) => name === env.HEDERA_NETWORK) ?? 'testnet';
  const publisher = hederaEntityId.safeParse(env.HEDERA_OPERATOR_ID);
  const mirror = env.HEDERA_MIRROR_URL;
  return {
    network,
    publisherAccountId: publisher.success ? publisher.data : null,
    mirrorUrl: (mirror && URL.canParse(mirror) ? mirror : PUBLIC_MIRROR_URLS[network]).replace(
      /\/+$/,
      '',
    ),
  };
}

/** Where the web server reaches the API. */
export const apiUrl = (env: Record<string, string | undefined> = process.env) =>
  (env.API_URL ?? 'http://127.0.0.1:4000').replace(/\/+$/, '');
