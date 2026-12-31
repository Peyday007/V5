#!/bin/sh
set -u
ROOT=$(cd "$(dirname "$0")" && pwd)
mode=$1
base=$2
cd "$ROOT"
set -- server/services/cash/opportunities.ts server/repos/cashAuthority.ts server/services/cash/authority.ts server/repos/cashMode.ts server/services/planning/contactAdmission.ts server/repos/register.ts server/services/planning/sessionPlanning.ts server/services/scenario/model.ts server/repos/cashLedger.ts server/services/cash/money.ts server/services/goals/spending.ts server/domain/sessionPlanning.ts
p=""
for i in "$@"; do p="$p $ROOT/$mode/$i"; done
node --experimental-strip-types "$base" $p
