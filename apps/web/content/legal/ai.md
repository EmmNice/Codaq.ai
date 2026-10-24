**Effective date:** 24 October 2026

**Last updated:** 24 October 2026

This document explains how Codaq uses artificial intelligence, what it can and cannot promise, and what you are responsible for. It forms part of the [Terms of Service](/legal/terms).

## 1. What the AI does

Codaq uses AI models to answer questions, plan apps, write and edit code, design interfaces, generate images and logos, find and fix problems, and answer support questions. The models come from several providers and are shown in the model picker, such as Claude, Amazon Nova, Llama and OpenAI open-weight models. Which models you can use depends on your plan.

AI output is generated from your instructions and the model's training. It can be incomplete, inaccurate, out of date, inconsistent, insecure, or unsuitable for your purpose, even when it looks correct.

## 2. No guarantee of correctness

Codaq does not guarantee that generated code, configuration, database structures, security suggestions or app behaviour will be correct or suitable for production. Codaq checks the agent's work automatically, for example by building the app, opening it in a browser, reviewing the design and scanning code for leaked keys and common flaws. These checks reduce problems but do not prove that an app is secure, legally compliant, scalable or free of defects. A successful build, a passing check or a working preview is not that proof either.

## 3. Your responsibility

Review and test the output before you rely on it, especially when an app handles payments, personal information, health or financial data, or important business processes. Carry out security reviews proportionate to the risk, keep copies of your work, and check dependencies, permissions, authentication, data handling and deployment settings.

Codaq is a development tool. It does not give legal, medical, financial, security or other professional advice, and its output must not be treated as such.

## 4. How models are chosen

With **Auto**, Codaq chooses a model for each request based on what you're asking and how large the job is, using lighter models for simple requests and stronger ones for bigger builds, from the models your plan includes.

You can also choose a model yourself. If the model chosen (by you or by Auto) is unavailable at that moment, Codaq continues with another available model on your plan so your work isn't interrupted, and tells you in the app which model took over. A replacement model is never more expensive than the one it replaces. You are charged at the rate of the model that actually did the work.

Codaq also uses supporting AI to provide the Services safely: a small model reads each message to choose a model, an automated safety screen checks messages for abuse and removes anything that looks like a password, key or card number, and a model reviews screenshots of your app during the agent's checks. These run as part of your request and are covered by our [Privacy Policy](/legal/privacy). Codaq does not use your content to train AI models.

## 5. The agent's actions

On paid plans, Codaq's agent can read and change your project's files, run commands and install packages in an isolated workspace, start your app and test it, create a database for the project, generate images, and ask you for API keys through a secure box that the AI never sees.

By default the agent asks your permission before risky steps, such as deleting or rewriting files you created, adding rarely used packages, or running commands that could destroy data. If you turn on autonomous mode, the agent makes these decisions itself; you are responsible for that choice. The agent never publishes or deploys on its own: publishing and deploying happen only when you choose them. Every change is saved as a version you can restore.

Do not assume an action succeeded unless the app shows it did. Changes the agent makes to services you connected, or to apps you published, happen in your own accounts and are your responsibility.

## 6. Generated content and rights

AI output may resemble existing material or include third-party components. Before you use output commercially, check that you have the rights you need and that its licences allow your use. Ownership and permitted use are covered in the [Intellectual Property Policy](/legal/intellectual-property).

## 7. Changes

AI features change as models, safety requirements and our infrastructure evolve. We may add, replace or retire models. Changes to the models included in a paid plan are announced to affected customers, and material changes to paid features follow the [Billing, Subscription and Refund Policy](/legal/billing) and the law.

Nothing in this document excludes rights or remedies that cannot legally be excluded.
