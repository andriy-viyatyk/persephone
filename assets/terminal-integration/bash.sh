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
__persephone_previous_prompt_command=${PROMPT_COMMAND-}
__persephone_first_prompt=1
# The initial prompt emits only A; every later prompt reports the finished command with D first.
PROMPT_COMMAND='__persephone_status=$?; if [ -n "$__persephone_first_prompt" ]; then unset __persephone_first_prompt; else printf "\033]133;D;%s\007" "$__persephone_status"; fi; printf "\033]133;A\007"; if [ -n "$__persephone_previous_prompt_command" ]; then eval "$__persephone_previous_prompt_command"; fi'
# Prompt strings decode \e and \a themselves; \[ \] keep the marker out of the prompt width.
PS1="${PS1}\[\e]133;B\a\]"
if [ "${BASH_VERSINFO[0]:-0}" -gt 4 ] || { [ "${BASH_VERSINFO[0]:-0}" -eq 4 ] && [ "${BASH_VERSINFO[1]:-0}" -ge 4 ]; }; then
    PS0="${PS0}\e]133;C\a"
fi
