// The tests run on a computer that asks for usage reports; no program we start may listen to it.
import { fileURLToPath } from 'node:url';

process.env.ORT_DISABLE_TELEMETRY = '0';
process.env.DO_NOT_TRACK = '0';

/** The first line of a stand-in program written in JavaScript. */
export const CHECK_REPORTS = `require(${JSON.stringify(fileURLToPath(new URL('./reports-off-check.cjs', import.meta.url)))});`;
