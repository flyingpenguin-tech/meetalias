# These docs

The documentation is built with [MkDocs](https://www.mkdocs.org) and [Material for MkDocs](https://squidfunk.github.io/mkdocs-material/), from the `docs/` folder and `mkdocs.yml` in the repository.

## Preview locally

The docs alone, reloading on save:

```sh
python3 -m venv .venv-docs
.venv-docs/bin/pip install -r docs/requirements.txt
.venv-docs/bin/mkdocs serve        # http://127.0.0.1:8000
```

`mkdocs build --strict` fails on broken links and warnings. The `Docs` workflow runs it on every push that changes the docs.

## The product name

Pages write the product's name as a variable, `{% raw %}{{ app }}{% endraw %}`. Its value is set once in `mkdocs.yml`:

```yaml
extra:
  app: MeetAlias
```

Change it there and every page follows. This uses the [macros plugin](https://mkdocs-macros-plugin.readthedocs.io/), so text that really contains double curly braces (for example GitHub Actions expressions) must be wrapped in a Jinja `raw` … `endraw` block; see the plugin's documentation.

## Publishing

The docs are published at [meetalias.com/docs](https://meetalias.com/docs/) together with the website, which lives in its own repository, [flyingpenguin-tech/meetalias-site](https://github.com/flyingpenguin-tech/meetalias-site). Its build script takes `docs/` and `mkdocs.yml` from a checkout of this repository, and its deploy script uploads the result to S3 behind CloudFront. Its README explains the setup, previews and the website screenshots.

Changes to the docs here go live the next time the website is deployed.

If you run your own fork, `mkdocs build` gives you a static site in `site/` that any web server or static host can serve. Set `site_url` in `mkdocs.yml` to its address.
