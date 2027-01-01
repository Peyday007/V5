#!/bin/sh
set -eu
cd "$(dirname "$0")"
mode=$1
script=${2:-g3-admission-replay.cjs}
set -- server/services/cash/opportunities.ts server/repos/cashAuthority.ts server/services/cash/authority.ts server/repos/cashMode.ts server/services/planning/contactAdmission.ts server/repos/register.ts server/services/planning/sessionPlanning.ts server/services/scenario/model.ts server/repos/cashLedger.ts server/services/cash/money.ts server/services/goals/spending.ts server/domain/sessionPlanning.ts server/domain/planReady.ts
p=""
for f in "$@"; do
 if [ "$f" = "server/services/planning/contactAdmission.ts" ] || [ "$f" = "server/services/planning/sessionPlanning.ts" ] || [ "$f" = "server/domain/planReady.ts" ]; then p="$p $mode/$f"; else p="$p native-app/$f"; fi
done
node --experimental-strip-types "$script" $p
