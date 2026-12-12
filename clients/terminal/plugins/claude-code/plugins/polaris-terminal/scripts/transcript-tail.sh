#!/bin/bash
# Reads the last user prompt and the last assistant reply out of a transcript.
#
# A transcript of a long session with many subagents runs to hundreds of MB, and this runs on
# every turn that ends. So only its last TRANSCRIPT_TAIL_BYTES are read; the cut first line fails
# `fromjson?` and is skipped. The whole file is read only when the last real prompt lies further
# back than that, which takes a turn whose tool output alone outgrew the window.
#
# Meta lines (command caveats, injected context) and sidechain lines (a subagent's own turns) are
# not what the person typed or what the main agent answered, so neither may stand in for them.
#
# Prints a JSON object {query, response}, both truncated for display.
TRANSCRIPT_TAIL_BYTES=$((4 * 1024 * 1024))

transcript_tail_filter='
    def text_of:
        if .message.content | type == "string" then .message.content
        else [.message.content[]? | select(.type == "text") | .text] | join(" ")
        end;
    def clip: if (. | length) > 200 then .[0:197] + "..." else . end;

    reduce (inputs | fromjson? | select(type == "object")
            | select((.isSidechain // false) == false and (.isMeta // false) == false)) as $line
        ({query: "", response: ""};
        if $line.type == "user"
           # A "user" line is either a real prompt or a tool result. Only the
           # former carries text, which is what tells them apart.
           and (($line.message.content | type) == "string"
                or ([$line.message.content[]? | select(.type == "text")] | length) > 0)
        then .query = ($line | text_of)
        elif $line.type == "assistant" and $line.message.content
        then .response = ($line | text_of)
        else .
        end)
    | {query: (.query | clip), response: (.response | clip)}
'

transcript_tail() {
    local path="$1"
    local empty='{"query":"","response":""}'
    if [ -z "$path" ] || [ ! -f "$path" ]; then
        printf '%s' "$empty"
        return 0
    fi

    local size result
    size=$(wc -c < "$path" 2>/dev/null || echo 0)
    if [ "$size" -gt "$TRANSCRIPT_TAIL_BYTES" ]; then
        result=$(tail -c "$TRANSCRIPT_TAIL_BYTES" "$path" | jq -nRc "$transcript_tail_filter" 2>/dev/null)
        case "$result" in
            '{"query":"",'*) ;;
            '') ;;
            *)
                printf '%s' "$result"
                return 0
                ;;
        esac
    fi

    jq -nRc "$transcript_tail_filter" "$path" 2>/dev/null || printf '%s' "$empty"
}
