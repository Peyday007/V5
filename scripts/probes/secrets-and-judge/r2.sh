#!/bin/bash
set -euo pipefail
P=$(gh api repos/Peyday007/V5/collaborators/crashdummybot/permission --jq '.user.permissions|"\(.admin) \(.maintain) \(.push)"')
echo "crashdummybot admin/maintain/push: $P"; [ "$P" = "false false true" ]
