# Beat 3 (0.4 launch): Bob's Claude Code starts in acme/api, already knowing the traces Alice's
# agent left (SessionStart hook). It leaves its own trace, gets told Alice is on the same files,
# asks her on orgchat, and Alice answers from her terminal (right pane).
# Run from the repo root with the demo relay on :18800, after docs/demo/setup-traces.sh:
#   vhs docs/demo/beat3-traces.tape
Output docs/demo/out/beat3-traces.mp4
Require tmux
Require claude
Set Shell bash
Set FontSize 15
Set Width 1440
Set Height 720
Set Padding 16
Set Theme "Builtin Dark"
Set TypingSpeed 35ms

Hide
Type "clear; docs/demo/start-panes-traces.sh" Enter
Sleep 5s
# first run only: accept the folder-trust prompt (harmless afterwards)
Down
Enter
Sleep 8s
Ctrl+L
Show

Type "I'm adding an index on orders.created_at. Leave a trace that I'm starting. If someone's on the same files, ask them on orgchat and wait for the answer."
Sleep 500ms
Enter
Sleep 50s

Ctrl+B
Type "o"
Sleep 300ms
Type "0042 merges in 10 min. Base yours on it as 0043, don't touch the orders block."
Enter
Sleep 30s
