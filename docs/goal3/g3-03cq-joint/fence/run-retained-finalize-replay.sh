#!/bin/bash
set -eu
ROOT=$(cd "$(dirname "$0")" && pwd)
MODE="${1:?before|corrected}"
if [[ "$MODE" == "baseline" ]]; then APP="$ROOT/../corrected"; else APP="$ROOT/$MODE"; fi
ARGS=( server/services/cash/opportunities.ts server/repos/cashAuthority.ts server/services/cash/authority.ts server/repos/cashMode.ts server/services/planning/contactAdmission.ts server/repos/register.ts server/services/planning/sessionPlanning.ts server/services/scenario/model.ts server/repos/cashLedger.ts server/services/cash/money.ts server/services/goals/spending.ts server/domain/sessionPlanning.ts )
for i in "${!ARGS[@]}"; do ARGS[$i]="$APP/${ARGS[$i]}"; done
node --experimental-strip-types "$ROOT/retained-finalize-replay.cjs" "${ARGS[@]}"
