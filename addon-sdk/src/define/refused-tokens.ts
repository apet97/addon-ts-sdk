import type { ClockifySignatureParser } from "../clockify/clockify-signature-parser";
import { AddonStorageError } from "../shared/errors";

const HOUR_MS = 3_600_000;
const WRONG_CLAIM = "ERR_JWT_CLAIM_VALIDATION_FAILED";

/**
 * Why the parser refused a token, when that can stop all requests of Clockify. Undefined for a token that is too old and
 * for one that is no token at all: a page that stays open and any stranger send those.
 */
function causeOf(error: unknown): { text: string; cause?: unknown } | undefined {
  const { code = "", claim } = Object(error) as { code?: string; claim?: string };
  if (code === "ERR_JWS_SIGNATURE_VERIFICATION_FAILED")
    return {
      text: "the signature of its token does not match the public key. If Clockify sent it, check the publicKey that you give the add-on. Without one, update the SDK, which has Clockify's key.",
    };
  if (code === WRONG_CLAIM && claim === "sub")
    return {
      text: "its token is for another add-on key. The key in the manifest must be the one under which the add-on is registered.",
    };
  if (/^ERR_(JOSE|JWS|JWT)_/.test(code) && code !== WRONG_CLAIM) return;
  // The error of a claim holds the whole content of the token.
  return {
    text: "the add-on could not check its token. Look at the publicKey that you give the add-on and at the clock of the server.",
    ...(!code && { cause: error }),
  };
}

/**
 * A parser that also reports why it refuses a token, because the answer is a bare 401. It reports each cause once an
 * hour, so that nobody can fill the log.
 */
export function reportingParser(
  parser: ClockifySignatureParser,
  report: (error: Error) => void,
  now: () => number,
): ClockifySignatureParser {
  const reported = new Map<string, number>();
  const parseClaims: ClockifySignatureParser["parseClaims"] = async (token) => {
    try {
      return await parser.parseClaims(token);
    } catch (error) {
      const found = causeOf(error);
      const last = found && reported.get(found.text);
      if (found && (last === undefined || now() - last >= HOUR_MS)) {
        reported.set(found.text, now());
        report(
          new AddonStorageError(`A request was refused: ${found.text}`, { cause: found.cause }),
        );
      }
      throw error;
    }
  };
  return Object.assign(Object.create(parser) as ClockifySignatureParser, { parseClaims });
}
