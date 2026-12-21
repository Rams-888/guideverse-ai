# Evaluation

This folder measures how well GuideVerse AI works, with numbers you can put in your report.
You write two datasets, run two commands, and get tables, charts and a list of mistakes.

## 1. Your two datasets (you write these)

| File | What | Target |
|---|---|---|
| `intent.csv` | `utterance,label` where label is `question`, `change_request` or `ambiguous` | 300 rows |
| `qa.csv` | `question,expected_page,expected_buttons,reference_answer` | 100 rows |

The files start with a few examples so you can see the format (60 and 24 rows).
**Write the rest yourself and replace the examples you don't like.** Examiners may ask how the data was made.

* Write the way real users write: short, long, typos, no question mark, polite requests, complaints.
* Include **hard cases**: "Can you make the font bigger?" is a *request* even though it is a question;
  "Is there a way to sort tasks?" is a *question*. Roughly half `question`, half `change_request`,
  and some `ambiguous` ones such as "hello" or "billing" (the right behaviour is to hand them to a human).
* In `qa.csv`, `expected_page` is a route such as `/billing`. If two pages would both be right, separate them with `;`
  (for example `/projects;/dashboard`). `expected_buttons` are the exact button or field names, separated by `;`.
  Leave it empty for questions that are not about a button.
* Ask a second person to label 50 of the utterances separately and compare: that gives you a "label agreement" figure.

### The fast way to write them: the workbench

    npm run eval:write

This opens a page in your browser (http://localhost:4100) where you type a message, press **Alt+1** (question),
**Alt+2** (change request) or **Alt+3** (ambiguous), and move straight on to the next. It warns about repeats as you type,
keeps the files in the right format, and shows how far you are. On the **Answers** tab you tick the page and the buttons
from the site map, so names can never be misspelt. It also offers a writing idea when you are stuck.
Close the CSV files in Excel while it is open. The first time you save, a copy of each file is kept in `eval/.backup`.
Stop it with Ctrl+C. The ideas are only prompts: you write every message and answer yourself.

Check your files at any time (this also checks that every page and button exists in the site map):

    npm run map:pilot:dry
    npm run eval:check

## 2. Run it

Start Docker, Ollama and the backend. Create a developer login if you don't have one
(`npm run account -- create --role developer --name Evaluator`), then in PowerShell:

    $env:EVAL_USER = "your-developer-username"
    $env:EVAL_PASS = "your-password"
    npm run eval:intent
    npm run eval:qa
    npm run eval:qa:noactions

* Nothing is saved to the review queue or activity feed during an evaluation.
* **It is slow on a CPU laptop** (several seconds per item). 300 utterances can take an hour or more.
  Leave the laptop plugged in and awake. If you stop it (Ctrl+C), run the same command again: it **carries on where it stopped**.
  Add `--fresh` to start over, or `--limit 20` for a quick trial.
* Each run saves a page in `eval/results/`. Open the `.html` file in your browser for the tables and charts.

## 3. What the numbers mean

* **Question vs. change request:** precision, recall and F1 for each class, a confusion matrix, and the share of messages
  handed to a human. A keyword-rule baseline (no AI) is scored on the same data so you can show what the AI adds.
  Hand-overs count against *recall* but not *precision*, because a person then decides.
* **Answer quality:** how often the right page is found first and in the top 3, how many of the expected buttons the answer names,
  how close the answer is to your reference answer (cosine similarity of embeddings), and the time per answer.
* **Baseline for answers:** `eval:qa:noactions` hides the buttons and fields from the AI. Compare the two runs to show what the
  build-time mapper's button data adds:

      npm run eval:compare -- eval/results/qa-XXXX.json eval/results/qa-noactions-XXXX.json

## 4. Honest limits to write in the report

* One small local model on one laptop; results will differ with another model.
* The pilot site is small (7 pages); the datasets are written by the project team.
* Similarity to a reference answer is only an approximate measure of quality.
