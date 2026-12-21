# Sourced by the scripts that talk to Stellar testnet. Its public servers
# sometimes turn work away for a moment ("preflight queue full; retry later",
# rate limits, timeouts). stellar_retry runs one stellar command and, for those
# answers only, tries again up to five times, waiting longer each time. Any
# other error is returned at once. Needs $STELLAR.
stellar_retry() {
  local err out i
  err=$(mktemp)
  for i in 1 2 3 4 5 6; do
    if out=$("$STELLAR" "$@" 2>"$err"); then
      cat "$err" >&2
      rm -f "$err"
      if [ -n "$out" ]; then printf '%s\n' "$out"; fi
      return 0
    fi
    cat "$err" >&2
    if [ "$i" = 6 ] || ! grep -qiE 'retry later|queue full|too many requests|rate limit|\b(429|502|503|504)\b|timed out|timeout|connection (reset|refused|closed)|temporarily unavailable|try again' "$err"; then
      rm -f "$err"
      return 1
    fi
    echo "Stellar testnet is busy. Trying again in $((i * 10)) seconds ($i of 5)" >&2
    sleep $((i * 10))
  done
}
