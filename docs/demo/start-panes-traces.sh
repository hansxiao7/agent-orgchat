#!/bin/bash
# Two panes for the Traces recording: left = Bob's Claude Code in his clone of acme/api,
# right = Alice's terminal (orgchat chat). Run setup-traces.sh first.
D=$(cd "$(dirname "$0")" && pwd)
T="tmux -L orgchat-demo -f $D/tmux.conf"
P=mcp__plugin_orgchat_orgchat__
TOOLS=${P}send,${P}wait_for_message,${P}list_peers,${P}read_inbox,${P}leave_trace,${P}read_traces
$T kill-server 2>/dev/null
$T new-session -d -s demo -x "${COLS:-170}" -y "${ROWS:-40}" -c "$D/workspace/traces/bob-api" "bash --norc"
$T split-window -h -l 40% -t demo -c "$D/workspace" "bash --norc"
$T send-keys -t demo:0.1 ". ./alice.env; PS1='$ '; clear; orgchat chat" Enter
$T send-keys -t demo:0.0 ". ../../bob.env; export ORGCHAT_NAME=bob-api; PS1='$ '; clear; claude --plugin-dir $D/../../client --allowedTools $TOOLS" Enter
$T select-pane -t demo:0.0
exec $T attach -t demo
