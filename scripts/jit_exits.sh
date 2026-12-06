#!/usr/bin/env bash
# List JavaScriptCore OSR exits and V8 deopts that happen after JIT training,
# per workload. Every line names an interpreter path the corpus in
# src/train.js does not reach. Run inside the container:
#   NEED_BENCH=1 ./scripts/cf_run.sh './scripts/jit_exits.sh [workload...]'
set +e; set +o pipefail
names=("$@")
if [ ${#names[@]} -eq 0 ]; then names=($(ls /tmp/workloads | grep -v manifest | sed 's/\.json$//')); fi
for w in "${names[@]}"; do
  args="--workload /tmp/workloads/$w.json --mode ${MODE:-warm} --warmup 0 --min-samples 6 --max-samples 6 --target-ms 0"
  BUN_JSC_printEachOSRExit=1 GUILLOTINE_TRAIN_LOG=1 GUILLOTINE_TRAIN_MS=${TRAIN_MS:-600} bun src/bench.js $args > /tmp/jsc.txt 2>&1
  GUILLOTINE_TRAIN_LOG=1 GUILLOTINE_TRAIN_MS=${TRAIN_MS:-600} node --trace-deopt-verbose src/bench.js $args > /tmp/v8.txt 2>&1
  echo "== $w jsc=$(sed -n '/trained/,$p' /tmp/jsc.txt | grep -c 'Speculation failure') v8=$(sed -n '/trained/,$p' /tmp/v8.txt | grep -c '^\[bailout (kind')"
  sed -n '/trained/,$p' /tmp/jsc.txt | grep 'Speculation failure' | sed -e 's/#[A-Za-z0-9]*:\[.*\] @ exit #[0-9]*//' -e 's/ with executeCounter.*//' | sort | uniq -c | sort -rn | head -6
  sed -n '/trained/,$p' /tmp/v8.txt | grep -A1 '^\[bailout (kind' | grep -v '^--' | sed -e 's/begin. deoptimizing 0x[0-9a-f]* //' -e 's/(sfi[^)]*)//' -e 's/, 0x.*//' -e 's/^ *;;; deoptimize at//' | paste - - | sed -e 's/\[bailout (kind: [a-z-]*, reason: //' | sort | uniq -c | sort -rn | cut -c1-200 | head -6
done
