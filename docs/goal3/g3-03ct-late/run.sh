#!/bin/sh
set -eu
cd "$(dirname "$0")"
mode=$1
set -- server/services/cash/opportunities.ts server/repos/cashAuthority.ts server/services/cash/authority.ts server/repos/cashMode.ts server/services/planning/contactAdmission.ts server/repos/register.ts server/services/planning/sessionPlanning.ts server/services/scenario/model.ts server/repos/cashLedger.ts server/services/cash/money.ts server/services/goals/spending.ts server/domain/sessionPlanning.ts server/domain/planReady.ts
p=""
for f in "$@"; do
 if [ "$f" = "server/services/planning/sessionPlanning.ts" ]; then p="$p $mode/$f"; else p="$p before/$f"; fi
done
node --experimental-strip-types late-replay.cjs $p
