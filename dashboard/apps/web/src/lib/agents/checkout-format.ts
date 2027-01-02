/**
 * Formatting a file as it is saved, the way its own repository formats: the
 * shell half of "Format on save" (`writeScript` in `checkout-scripts.ts`).
 */

/**
 * Defines `neat`: the text on its input, as the repository's formatter writes
 * the file at `$f`. Fails where there is no formatter, where none is set up for
 * this repository, or where the text does not parse; the file is then saved as
 * typed. Each tool runs from the folder it is installed in, whose ignore file
 * counts.
 */
export const FORMAT_SCRIPT: string = String.raw`
has() { command -v "$1" >/dev/null 2>&1; }
has timeout && limit='timeout 15' || limit=
# The nearest "$1" at or above the file's folder, inside the checkout.
up() {
    d=$f
    while :; do
        case $d in */*) d=\${d%/*};; *) d=.;; esac
        [ -e "$d/$1" ] && { printf %s "$d/$1"; return 0; }
        [ "$d" = . ] && return 1
    done
}
neat() {
    case $f in
        *.go) has gofmt && $limit gofmt; return;;
        *.rs)
            manifest=$(up Cargo.toml) || return 1
            edition=$(sed -n 's/^edition *= *"\([0-9]*\)".*/\1/p' "$manifest" | head -n 1)
            has rustfmt && $limit rustfmt --quiet --edition "\${edition:-2021}"; return;;
        *.py|*.pyi)
            up ruff.toml >/dev/null || up .ruff.toml >/dev/null ||
                { project=$(up pyproject.toml) && grep -q '^\[tool\.ruff' "$project"; } || return 1
            tool=$(up .venv/bin/ruff) || tool=ruff
            $limit "$tool" format --quiet --stdin-filename "$f" -; return;;
    esac
    if { up biome.json || up biome.jsonc; } >/dev/null && tool=$(up node_modules/.bin/biome); then
        home=\${tool%/node_modules/*}
        (cd "$home" && $limit ./node_modules/.bin/biome format --stdin-file-path="\${f#"$home"/}"); return
    fi
    tool=$(up node_modules/.bin/prettier) || return 1
    home=\${tool%/node_modules/*}
    (
        cd "$home" && name=\${f#"$home"/} &&
            $limit ./node_modules/.bin/prettier --find-config-path "$name" </dev/null >/dev/null &&
            $limit ./node_modules/.bin/prettier --stdin-filepath "$name"
    )
}
`.replaceAll("\\${", "${");
