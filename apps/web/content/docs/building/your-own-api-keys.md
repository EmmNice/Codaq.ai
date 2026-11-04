On a paid plan (Plus, Scale, Team or Pay as you go) you can use your own key from **OpenAI**, **Anthropic**, **Google Gemini** or **OpenRouter**. Codaq's agent and chat then run on your key, and those requests use **no Codaq AI credit**: your provider bills you directly.

## Add a key

1. Open **Settings → API integration**.
2. Choose the provider, paste the key and select **Check and save**. Codaq checks the key with the provider first. A wrong, revoked or out-of-credit key isn't saved, and you see why.
3. Pick the model to use from the list your key can access.

Codaq doesn't judge a key by how it looks. Providers change their key formats from time to time (Google's newer keys start with `AQ.`, for example), so any key without spaces is sent to the provider, and the provider decides whether it's valid.

Each provider has its own card, where you can turn the key on or off, change the model, replace the key or delete it.

## Choose a model

After a key is saved, its card lists every model the key can use, with each model's name and context size. Search the list to find one; on OpenRouter, models that cost nothing are marked **Free** and you can show only those. When you choose a model, Codaq sends it one short test request first and switches only if it answers. Only models that can run the agent (text and tool calls) are listed.

Providers add models often. Select **Refresh models** to fetch the latest list for your key.

## Use it

In the picker next to the prompt box, choose your key under **Your API keys** (for example "OpenAI key"). Every request you send while it's selected runs on your key. To go back to Codaq's models, choose **Auto** or a Codaq mode.

## What's charged

- **AI on your key:** nothing from your Codaq credit. The provider charges your account at its own prices.
- **Workspace time** (while the agent runs and checks your code), Console runs and databases are still charged from your credit as usual, because they run on Codaq's servers.
- With your own key, Codaq doesn't use its own AI for extras: no screenshot design review, generated images or logo kit on those requests.

## When your key stops working

If your provider says the key is **out of credit**, **revoked** or **not allowed** to use the model, Codaq stops the request and tells you in the chat, with a **Use Codaq's models and try again** button. The problem also shows on the key's card in Settings until the key works again. You can:

- add credit with your provider, then try again,
- switch to Codaq's models with the button (or choose Auto),
- or turn the key off in Settings → API integration. If it was selected, Codaq switches you back to Auto automatically.

If the provider is only rate-limiting you, Codaq waits and retries a few times before giving up.

## How keys are protected

- Keys are encrypted with AES-256-GCM before they're stored. The encryption keys are held in a separate key service, not in the database.
- A key is only decrypted on Codaq's servers, in memory, for the request that uses it. It's never sent to your browser, shown again or written to logs.
- Requests to your provider go from Codaq's servers to the provider's official address only.

## Free plan

Free accounts can't add keys. Upgrade to a paid plan to use your own.
