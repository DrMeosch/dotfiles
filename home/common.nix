{ config, lib, pkgs, user, homeDir, ... }:

let
  # Config files live in the repo and are symlinked out of the Nix store so you
  # can edit them in place and have changes take effect without a rebuild.
  # bootstrap.sh symlinks the repo to ~/.dotfiles, which is what these resolve against.
  dotfiles = "${config.home.homeDirectory}/.dotfiles";
in
{
  home.username = user;
  home.homeDirectory = homeDir;
  home.stateVersion = "24.11";

  # Required on non-NixOS distros (Arch, Ubuntu, WSL2): wires up session
  # variables, man pages, and /etc profile integration for home-manager.
  targets.genericLinux.enable = true;

  # Let home-manager manage itself.
  programs.home-manager.enable = true;

  home.packages = with pkgs; [
    # cli i use constantly
    ripgrep   # fast search
    fd        # fast find
    jq        # json on the command line
    lazygit
    neovim
    tmux
    rustup    # rust toolchains (cargo, rustc); rust-analyzer via `rustup component add`
    tree-sitter  # nvim-treesitter needs the CLI; otherwise LazyVim installs it via mason on first start
    nodejs    # Mason installs markdownlint-cli2 and markdown-toc with npm; markdown-preview runs on it when it has no prebuilt binary
    marksman  # Markdown language server for Neovim (a .NET binary, so Nix rather than Mason)
    # Note: fzf, git and starship are installed by their programs.* blocks below,
    # so they are not repeated here.
  ];

  home.sessionVariables.EDITOR = "nvim";

  # cargo install puts binaries here (rustup's proxies come from the rustup package itself).
  home.sessionPath = [ "${config.home.homeDirectory}/.cargo/bin" ];

  programs.zsh = {
    enable = true;
    autosuggestion.enable = true;      # ghost text from history
    syntaxHighlighting.enable = true;  # commands turn green when valid
    history = {
      size = 50000;
      save = 50000;
      ignoreDups = true;
      share = false;                   # DrMeosch's setup kept per-shell history
    };
    initContent = ''
      bindkey '^f' autosuggest-accept
    '';
    shellAliases = {
      ".." = "cd ..";
      ll = "ls -lah";
      v = "nvim -p";
      add = "git add .";
      push = "git push";
      pull = "git pull";
      m = "git switch main";
      cc = "claude --dangerously-skip-permissions";
      co = "codex --full-auto";
    };
  };

  # fzf keybindings (Ctrl-R history, Ctrl-T files) and completion in zsh.
  programs.fzf = {
    enable = true;
    enableZshIntegration = true;
  };

  programs.starship = {
    enable = true;
    settings = {
      add_newline = false;
      format = "$directory$git_branch$git_status$cmd_duration$line_break$character";
      character = {
        success_symbol = "[❯](purple)";
        error_symbol = "[❯](red)";
      };
      cmd_duration.format = "[$duration]($style) ";
    };
  };

  # Git is installed above; identity is deliberately left unset so each machine
  # sets its own. See the README ("Git identity") to manage it declaratively.
  programs.git = {
    enable = true;
    settings = {
      init.defaultBranch = "main";
      pull.rebase = true;
    };
  };

  # Edit-in-place: the real files stay in the repo, ~/ and ~/.config point at them.
  home.file.".config/nvim".source =
    config.lib.file.mkOutOfStoreSymlink "${dotfiles}/home/.config/nvim";

  # tmux: config plus the theme files it sources. ~/.tmux/ itself stays a real
  # directory because tpm clones its plugins into ~/.tmux/plugins (the config
  # bootstraps tpm on first start), so only dark.conf and light.conf are linked.
  # current-theme.conf is mutable state (a theme switcher rewrites it), so it is
  # seeded from dark.conf once.
  home.file.".tmux.conf".source =
    config.lib.file.mkOutOfStoreSymlink "${dotfiles}/home/.tmux.conf";
  home.file.".tmux/dark.conf".source =
    config.lib.file.mkOutOfStoreSymlink "${dotfiles}/home/.tmux/dark.conf";
  home.file.".tmux/light.conf".source =
    config.lib.file.mkOutOfStoreSymlink "${dotfiles}/home/.tmux/light.conf";
  home.activation.tmuxCurrentTheme = lib.hm.dag.entryAfter [ "linkGeneration" ] ''
    if [ ! -e "$HOME/.tmux/current-theme.conf" ]; then
      $DRY_RUN_CMD cp "${dotfiles}/home/.tmux/dark.conf" "$HOME/.tmux/current-theme.conf"
    fi
  '';

  # Shared agent instructions for Claude / Codex / opencode / Pi, plus Claude settings.
  home.file.".claude/settings.json".source =
    config.lib.file.mkOutOfStoreSymlink "${dotfiles}/home/.claude/settings.json";
  home.file.".claude/CLAUDE.md".source =
    config.lib.file.mkOutOfStoreSymlink "${dotfiles}/home/AGENTS.md";
  home.file.".codex/AGENTS.md".source =
    config.lib.file.mkOutOfStoreSymlink "${dotfiles}/home/AGENTS.md";
  home.file.".config/opencode/AGENTS.md".source =
    config.lib.file.mkOutOfStoreSymlink "${dotfiles}/home/AGENTS.md";
  home.file.".pi/agent/AGENTS.md".source =
    config.lib.file.mkOutOfStoreSymlink "${dotfiles}/home/AGENTS.md";

  # Keep Pi's credential and runtime state local by linking only authored files.
  home.file.".pi/agent/themes".source =
    config.lib.file.mkOutOfStoreSymlink "${dotfiles}/home/.pi/agent/themes";
  home.file.".pi/agent/extensions".source =
    config.lib.file.mkOutOfStoreSymlink "${dotfiles}/home/.pi/agent/extensions";
  home.file.".pi/agent/models.json".source =
    config.lib.file.mkOutOfStoreSymlink "${dotfiles}/home/.pi/agent/models.json";
  # settings.json is mutable state (Pi and /compact-at write to it), so each machine has
  # its own file, seeded from the repo's. After linkGeneration, which removes the link
  # into the checkout that older revisions had.
  home.activation.piSettings = lib.hm.dag.entryAfter [ "linkGeneration" ] ''
    PATH="${pkgs.jq}/bin:$PATH" $DRY_RUN_CMD "${dotfiles}/scripts/seed-pi-settings.sh" \
      "${dotfiles}/home/.pi/agent/settings.json" "$HOME/.pi/agent/settings.json"
  '';
}
