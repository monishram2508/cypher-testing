# cypher-testing

Benchmarks how well language models turn English questions into Cypher. Read the
last entry and "Next" in `NOTES.md` for the current state, `README.md` for the
commands, and `nba/README.md` and `company/README.md` for the two CypherBench graphs.

## Rules

- Before any run that calls a real model, say how many calls it makes and the
  rough cost, and ask. `lib/providers.js` is the only file that calls models.
- The archive prompts must stay identical to round 2, or old scores cannot be
  compared. `test/rounds.test.js` checks this.
- This repository is public. Keep unpublished plans and personal details out.
- Never print or commit `.env`, `.env.kaggle` or `.env.nba`.
- Make the smallest change that fully works, and run `npm test` after it.
- Explain results in plain English.

## Setting up a cloud session

The NBA data, the database and the logins are not in the repository.

1. Allowed domains for the environment: `huggingface.co` and `*.hf.co` for the
   data. Model runs also need `api.groq.com`, `*.kaggle.com` and `*.kaggle.net`.
2. Start Docker if `docker info` fails: run `sudo dockerd` in the background.
   `sudo service docker start` can fail there with a `ulimit` error.
3. Download the data with the `curl` commands under "CypherBench graphs" in `README.md`.
4. Load and check a version:

   ```bash
   node tools/nba.js load combined
   npm run validate-gold -- --round combined    # expect: all 257 run
   ```

For model runs, set `GROQ_API_KEY` and `KAGGLE_API_TOKEN` in the environment,
then `pip install -U kaggle` and run the `kaggle benchmarks init` command from
`README.md`. That login lasts two hours. The token has to be a variable for this:
the `kaggle` command cannot log in with one saved as a network secret, because it
sends the token in the request body and the proxy only fills in the header.
With a network secret, use the library behind it instead: `KaggleClient` from
`kagglesdk` with any text as `api_token`, then
`models.model_proxy_api_client.create_default_model_proxy_token`. Save its address,
token and expiry time in `.env.kaggle` under the names used in `lib/providers.js`.

If `curl` reaches a site but Node does not, the session's proxy is the likely
cause. Try `NODE_USE_ENV_PROXY=1`, with `localhost` in `NO_PROXY`.
