// Step 3a — second identity authenticates. Prints ONLY the second DID.
import { makeClientForKey, secondKey, stamp, balanceOf } from "./lib.ts";

const { client, did } = await makeClientForKey(secondKey());
console.log("stamp:", stamp());
console.log("second_did:", did);
const b = await balanceOf(client);
console.log("second_balance_base_units:", b.base, "fmt:", b.fmt);
process.exit(0);
