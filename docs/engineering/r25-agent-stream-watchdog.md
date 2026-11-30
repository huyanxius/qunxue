# R25 stream watchdog staging checks

The per-attempt 20 s response-header and 30 s nonempty-byte idle limits are provisional. SSE heartbeat comments count as bytes; the server's 300 s worker progress timeout is separate. No total client deadline and no watchdog replay.

Before release, measure header and inter-byte timings on the actual staging proxy path with representative desktop/mobile browsers, hidden tabs, cold starts and slow networks. Check that heartbeat comments reach clients promptly and streams over five minutes can complete. Verify that watchdog timeouts retain visible content and stop the reader, that the existing key is used for explicit recovery, and that user cancellation and terminal-delivered/stalled-EOF races do not surface a second failure. Collect timing/phase and no prompt or token data. Simulated clocks and standards-based readers verify logic, not production latency or delivery.
