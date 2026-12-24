# usage: qa-n09.sh <r1|r3|…> [단계 이름 앞부분]
d=$(cd "$(dirname "$0")" && pwd -W)
timeout ${N09_LIMIT:-118} ego-browser nodejs -e "globalThis.process.env.N09_ONLY='${2:-}'; await import('file:///$d/qa-n09-$1.mjs')" 2>&1 | tail -${3:-45}
