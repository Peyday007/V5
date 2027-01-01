#!/bin/bash
set -u
cd "$(dirname "$0")"
orig=../g3-03cq-fence-owned/after
node --experimental-strip-types legacy-replay.cjs "$orig/server/services/cash/opportunities.ts" "$orig/server/repos/cashAuthority.ts" "$orig/server/services/cash/authority.ts" "$orig/server/repos/cashMode.ts" "$orig/server/services/planning/contactAdmission.ts" "$1/server/repos/register.ts" "$1/server/services/planning/sessionPlanning.ts" "$orig/server/services/scenario/model.ts" "$orig/server/repos/cashLedger.ts" "$orig/server/services/cash/money.ts" "$orig/server/services/goals/spending.ts" "$orig/server/domain/sessionPlanning.ts"
