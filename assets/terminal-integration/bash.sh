# Loaded as the interactive bash rcfile; keep the user's normal setup and prompt.
if [ "${PERSEPHONE_SHELL_LOGIN-}" = "1" ]; then
    if [ -r /etc/profile ]; then
        source /etc/profile
    fi
    for __persephone_profile in "$HOME/.bash_profile" "$HOME/.bash_login" "$HOME/.profile"; do
        if [ -r "$__persephone_profile" ]; then
            source "$__persephone_profile"
            break
        fi
    done
    unset PERSEPHONE_SHELL_LOGIN __persephone_profile
elif [ -r "$HOME/.bashrc" ]; then
    source "$HOME/.bashrc"
fi
__persephone_first_prompt=1
# Runs before the user's PROMPT_COMMAND. It returns the status it found, and the caller passes "$_" as the only
# argument, so the user's commands see the same $? and $_ as without it. The initial prompt emits only A;
# every later prompt reports the finished command with D first. The call is made in an && list, so a failed
# command does not run the user's ERR trap again and does not end a shell with `set -e`.
__persephone_prompt() {
    local status=$?
    if [ -n "${__persephone_first_prompt-}" ]; then unset __persephone_first_prompt
    else printf '\033]133;D;%s\007' "$status"; fi
    printf '\033]133;A\007'
    return "$status"
}
# Runs after the user's PROMPT_COMMAND, which may have set PS1 or PS0 anew. Prompt strings decode \e and \a
# themselves; \[ \] keep the marker out of the prompt width.
__persephone_marks() {
    case ${PS1-} in
        *'133;B'*) ;;
        *) PS1="${PS1-}"'\[\e]133;B\a\]' ;;
    esac
    if [ "${BASH_VERSINFO[0]}" -gt 4 ] || { [ "${BASH_VERSINFO[0]}" -eq 4 ] && [ "${BASH_VERSINFO[1]}" -ge 4 ]; }; then
        case ${PS0-} in
            *'133;C'*) ;;
            *) PS0="${PS0-}"'\e]133;C\a' ;;
        esac
    fi
}
# Bash 5.1+ runs every element of an array PROMPT_COMMAND; each element then sees $? of the command by itself.
# Older versions run only the first element, so they take the string branch.
if { [ "${BASH_VERSINFO[0]}" -gt 5 ] || { [ "${BASH_VERSINFO[0]}" -eq 5 ] && [ "${BASH_VERSINFO[1]}" -ge 1 ]; }; } \
    && [[ "$(declare -p PROMPT_COMMAND 2>/dev/null)" == "declare -a"* ]]; then
    PROMPT_COMMAND=('__persephone_prompt "$_" && : "$_"' "${PROMPT_COMMAND[@]}" __persephone_marks)
else
    PROMPT_COMMAND='__persephone_prompt "$_" && : "$_"'$'\n'"${PROMPT_COMMAND:+${PROMPT_COMMAND}$'\n'}"__persephone_marks
fi
