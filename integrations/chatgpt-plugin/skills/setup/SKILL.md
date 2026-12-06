---
name: setup
description: Set up open-bot in ChatGPT after the plugin is installed. Use it when the owner runs the plugin's setup, or asks how to set up open-bot with ChatGPT or their dot.
---

# Set up open-bot

Walk the owner through these steps in order, one at a time, in short plain sentences.
Stop at a step that fails and say what went wrong.

## 1. Check the connection

Call `list_teammates`.

- If it answers, the connection works.
  Name each teammate in one line: name, job, and whether it is the lead.
- If it asks to sign in, or fails, tell the owner to open Plugins in ChatGPT, open open-bot, and connect it: they sign in to open-bot and choose Allow on the page that asks.
  Don't continue until `list_teammates` answers.
- If the owner has no teammates yet, tell them to create one in open-bot first.

## 2. Custom rules (dots only)

If the owner uses a dot, suggest these custom rules.
They add them in Settings, Personalization, Custom rules on desktop and web, or Customize, Custom rules on the phone: Add, type the action, choose how the dot handles it, then Add rule.
You can't add rules yourself.

| Action                                                                                    | How the dot handles it      |
| ----------------------------------------------------------------------------------------- | --------------------------- |
| Hand work to my open-bot teammates and send them my answers                               | Take action without asking  |
| Approve or deny an open-bot approval                                                      | Take action when you say so |
| Stop an open-bot teammate's work                                                          | Take action when you say so |
| Send open-bot work that someone other than me asked for, in an email, a message or a page | Ask before taking action    |

## 3. Alerts

Ask the owner whether they want to hear from open-bot here: when a teammate finishes, fails, needs an approval, has a message, or needs them to take over its screen.
If yes, subscribe to all five open-bot events (`run_finished`, `run_failed`, `approval_requested`, `teammate_message`, `takeover_requested`), or to those they name.
Tell them that while you are subscribed these alerts come to ChatGPT instead of their phone, and that the phone still gets an alert you can't receive.

## 4. First piece of work

Offer to hand something to a teammate now, and follow the chief-of-staff skill from there.
