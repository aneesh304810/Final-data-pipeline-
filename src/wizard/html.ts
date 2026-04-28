/**
 * Render the wizard webview HTML. We deliberately do NOT load this from
 * a static .html file — that adds an extra resource path the CSP has
 * to allow, and the only dynamic part (the nonce) needs to be inserted
 * server-side anyway.
 *
 * Design notes:
 *   - Uses VS Code's CSS theme variables so the wizard inherits the
 *     user's color theme automatically. No hardcoded colors.
 *   - All form state lives in the webview JS; we send a single
 *     {type:'generate', payload} message when the user clicks Create.
 *   - No frameworks, no bundler. ~250 lines of vanilla HTML+JS keeps
 *     the surface tiny for security review.
 */
export function renderWizardHtml(nonce: string): string {
  const csp = [
    "default-src 'none'",
    "style-src 'unsafe-inline'",
    `script-src 'nonce-${nonce}'`,
    "img-src data:"
  ].join('; ');

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta http-equiv="Content-Security-Policy" content="${csp}">
  <title>Create dbt Model</title>
  <style>
    :root { color-scheme: light dark; }
    body {
      font-family: var(--vscode-font-family);
      font-size: var(--vscode-font-size);
      color: var(--vscode-foreground);
      background: var(--vscode-editor-background);
      margin: 0; padding: 24px 32px; max-width: 720px;
    }
    h1 { font-size: 1.3rem; margin: 0 0 4px; font-weight: 600; }
    .subtitle { opacity: 0.65; margin-bottom: 24px; font-size: 0.9rem; }

    .stepper { display: flex; gap: 4px; margin-bottom: 24px; }
    .step-pill {
      flex: 1; padding: 6px 8px; text-align: center; font-size: 0.8rem;
      border-bottom: 2px solid var(--vscode-panel-border);
      opacity: 0.5;
    }
    .step-pill.active {
      border-bottom-color: var(--vscode-focusBorder);
      opacity: 1; font-weight: 600;
    }
    .step-pill.done { opacity: 0.85; border-bottom-color: var(--vscode-charts-green, #28a745); }

    .step { display: none; }
    .step.active { display: block; }

    fieldset {
      border: 1px solid var(--vscode-panel-border);
      border-radius: 4px; padding: 12px 16px; margin-bottom: 16px;
    }
    legend { font-size: 0.85rem; font-weight: 600; padding: 0 6px; }

    label { display: block; font-size: 0.85rem; margin: 8px 0 4px; opacity: 0.85; }
    input[type=text], select {
      width: 100%; box-sizing: border-box;
      padding: 6px 8px; font: inherit; color: var(--vscode-input-foreground);
      background: var(--vscode-input-background);
      border: 1px solid var(--vscode-input-border, var(--vscode-panel-border));
      border-radius: 2px;
    }
    input[type=text]:focus, select:focus {
      outline: 1px solid var(--vscode-focusBorder); outline-offset: -1px;
    }
    .hint { opacity: 0.55; font-size: 0.78rem; margin-top: 2px; }

    .layer-grid { display: grid; grid-template-columns: repeat(3, 1fr); gap: 8px; }
    .layer-card {
      padding: 12px; border: 1px solid var(--vscode-panel-border);
      border-radius: 4px; cursor: pointer; user-select: none;
    }
    .layer-card.selected {
      border-color: var(--vscode-focusBorder);
      background: var(--vscode-list-activeSelectionBackground);
      color: var(--vscode-list-activeSelectionForeground);
    }
    .layer-card .name { font-weight: 600; margin-bottom: 4px; }
    .layer-card .desc { font-size: 0.78rem; opacity: 0.75; }

    .toggles label { display: flex; align-items: center; gap: 8px; margin: 6px 0; }
    .toggles input[type=checkbox] { margin: 0; }

    .fk-row {
      display: grid; grid-template-columns: 1fr 1fr 1fr auto;
      gap: 6px; align-items: end; margin-bottom: 6px;
    }
    .fk-row label { margin: 0; }
    .fk-row button.remove {
      padding: 6px 10px;
      background: transparent;
      color: var(--vscode-foreground);
      border: 1px solid var(--vscode-panel-border);
    }

    .actions {
      display: flex; justify-content: space-between; gap: 8px;
      padding-top: 16px; border-top: 1px solid var(--vscode-panel-border);
    }
    button {
      padding: 6px 14px; font: inherit;
      background: var(--vscode-button-background);
      color: var(--vscode-button-foreground);
      border: none; border-radius: 2px; cursor: pointer;
    }
    button:hover { background: var(--vscode-button-hoverBackground); }
    button.secondary {
      background: var(--vscode-button-secondaryBackground, transparent);
      color: var(--vscode-button-secondaryForeground, var(--vscode-foreground));
      border: 1px solid var(--vscode-panel-border);
    }
    button.secondary:hover { background: var(--vscode-button-secondaryHoverBackground, var(--vscode-list-hoverBackground)); }
    button:disabled { opacity: 0.4; cursor: not-allowed; }

    .errors {
      background: var(--vscode-inputValidation-errorBackground, #5a1d1d);
      border: 1px solid var(--vscode-inputValidation-errorBorder, #be1100);
      color: var(--vscode-inputValidation-errorForeground, var(--vscode-foreground));
      padding: 8px 12px; border-radius: 3px; margin-bottom: 12px;
      font-size: 0.85rem; display: none;
    }
    .errors.show { display: block; }
    .errors ul { margin: 4px 0 0 16px; padding: 0; }
  </style>
</head>
<body>
  <h1>Create dbt Model</h1>
  <div class="subtitle">Generate a model file, schema.yml, and tests with one click.</div>

  <div class="stepper">
    <div class="step-pill active" data-pill="1">1. Layer</div>
    <div class="step-pill" data-pill="2">2. Metadata</div>
    <div class="step-pill" data-pill="3">3. Features</div>
  </div>

  <div class="errors" id="errors"></div>

  <!-- Step 1 -->
  <section class="step active" data-step="1">
    <fieldset>
      <legend>Layer</legend>
      <div class="layer-grid">
        <div class="layer-card" data-layer="staging">
          <div class="name">Staging</div>
          <div class="desc">1:1 with a source. Renaming and casting only.</div>
        </div>
        <div class="layer-card" data-layer="intermediate">
          <div class="name">Intermediate</div>
          <div class="desc">Reusable transformations between staging and marts.</div>
        </div>
        <div class="layer-card" data-layer="mart">
          <div class="name">Mart</div>
          <div class="desc">Business-facing fact or dimension table.</div>
        </div>
      </div>
    </fieldset>

    <fieldset id="mart-kind-section" style="display: none;">
      <legend>Mart kind</legend>
      <select id="martKind">
        <option value="fact">Fact (fct_)</option>
        <option value="dimension">Dimension (dim_)</option>
      </select>
    </fieldset>
  </section>

  <!-- Step 2 -->
  <section class="step" data-step="2">
    <fieldset>
      <legend>Identity</legend>
      <label for="name">Model name (without prefix)</label>
      <input type="text" id="name" placeholder="opportunities" autocomplete="off">
      <div class="hint">snake_case, 1-63 chars, starts with a letter. The prefix (stg_, int_, fct_, dim_) is added automatically.</div>

      <label for="primaryKey">Primary key column</label>
      <input type="text" id="primaryKey" placeholder="opportunity_id" autocomplete="off">
    </fieldset>

    <fieldset>
      <legend>Source / upstream</legend>
      <div id="staging-source" style="display: none;">
        <label for="sourceName">Source name</label>
        <input type="text" id="sourceName" placeholder="salesforce" autocomplete="off">
        <label for="sourceTable">Source table</label>
        <input type="text" id="sourceTable" placeholder="opportunities" autocomplete="off">
        <div class="hint">Maps to <code>{{ source('salesforce', 'opportunities') }}</code> in the SQL.</div>
      </div>
      <div id="upstream-models" style="display: none;">
        <label for="upstream">Upstream model(s), comma separated</label>
        <input type="text" id="upstream" placeholder="stg_salesforce__opportunities, dim_accounts" autocomplete="off">
        <div class="hint">Each name becomes a <code>{{ ref('...') }}</code> in the SQL.</div>
      </div>
    </fieldset>

    <fieldset>
      <legend>Foreign keys (optional)</legend>
      <div id="fk-list"></div>
      <button class="secondary" id="add-fk" type="button">Add foreign key</button>
    </fieldset>

    <fieldset>
      <legend>Optional columns</legend>
      <label for="incrementalColumn">Incremental column (timestamp)</label>
      <input type="text" id="incrementalColumn" placeholder="updated_at" autocomplete="off">
      <label for="partitionColumn">Partition column</label>
      <input type="text" id="partitionColumn" placeholder="event_date" autocomplete="off">
    </fieldset>
  </section>

  <!-- Step 3 -->
  <section class="step" data-step="3">
    <fieldset>
      <legend>Feature toggles</legend>
      <div class="toggles">
        <label><input type="checkbox" id="generateTests" checked> Generate tests (not_null, unique, relationships)</label>
        <label><input type="checkbox" id="generateDocs" checked> Generate documentation placeholders</label>
        <label><input type="checkbox" id="incremental"> Incremental materialization</label>
        <label><input type="checkbox" id="enforceNaming" checked> Enforce naming conventions (recommended)</label>
      </div>
    </fieldset>
    <fieldset>
      <legend>Summary</legend>
      <div id="summary" class="hint"></div>
    </fieldset>
  </section>

  <div class="actions">
    <button class="secondary" id="back" disabled>Back</button>
    <div>
      <button class="secondary" id="cancel">Cancel</button>
      <button id="next">Next</button>
    </div>
  </div>

  <script nonce="${nonce}">
    (function() {
      const vscode = acquireVsCodeApi();
      const state = {
        step: 1,
        layer: null,
        martKind: 'fact',
        foreignKeys: []
      };

      const $ = (id) => document.getElementById(id);
      const errors = $('errors');

      // Layer selection
      document.querySelectorAll('.layer-card').forEach((card) => {
        card.addEventListener('click', () => {
          document.querySelectorAll('.layer-card').forEach((c) => c.classList.remove('selected'));
          card.classList.add('selected');
          state.layer = card.dataset.layer;
          $('mart-kind-section').style.display = state.layer === 'mart' ? '' : 'none';
          // Update step 2 source/upstream UI.
          $('staging-source').style.display = state.layer === 'staging' ? '' : 'none';
          $('upstream-models').style.display = state.layer !== 'staging' ? '' : 'none';
        });
      });

      // Stepper
      function setStep(n) {
        state.step = n;
        document.querySelectorAll('.step').forEach((el) => el.classList.toggle('active', Number(el.dataset.step) === n));
        document.querySelectorAll('.step-pill').forEach((el) => {
          const num = Number(el.dataset.pill);
          el.classList.toggle('active', num === n);
          el.classList.toggle('done', num < n);
        });
        $('back').disabled = n === 1;
        $('next').textContent = n === 3 ? 'Create' : 'Next';
        if (n === 3) renderSummary();
      }

      $('back').addEventListener('click', () => { if (state.step > 1) setStep(state.step - 1); });
      $('next').addEventListener('click', () => {
        if (state.step < 3) {
          if (!validateStep(state.step)) return;
          setStep(state.step + 1);
        } else {
          submit();
        }
      });
      $('cancel').addEventListener('click', () => vscode.postMessage({ type: 'cancel' }));

      // Foreign-key dynamic rows
      $('add-fk').addEventListener('click', () => addForeignKey());
      function addForeignKey(values) {
        const v = values || { column: '', references: '', field: '' };
        const row = document.createElement('div');
        row.className = 'fk-row';
        row.innerHTML = \`
          <div><label>Column</label><input type="text" data-fk="column" placeholder="account_id"></div>
          <div><label>References model</label><input type="text" data-fk="references" placeholder="dim_accounts"></div>
          <div><label>Field</label><input type="text" data-fk="field" placeholder="account_id"></div>
          <button class="remove" type="button">Remove</button>
        \`;
        row.querySelector('button.remove').addEventListener('click', () => row.remove());
        row.querySelectorAll('input').forEach((inp) => {
          inp.value = v[inp.dataset.fk];
        });
        $('fk-list').appendChild(row);
      }

      // Validation
      function showErrors(list) {
        if (!list || list.length === 0) {
          errors.classList.remove('show');
          errors.innerHTML = '';
          return;
        }
        errors.classList.add('show');
        errors.innerHTML = '<strong>Please fix:</strong><ul>' +
          list.map((e) => '<li>' + escapeHtml(e) + '</li>').join('') +
          '</ul>';
      }
      function escapeHtml(s) {
        return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;')
          .replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
      }
      function validateStep(n) {
        const errs = [];
        if (n === 1 && !state.layer) errs.push('Pick a layer first.');
        if (n === 2) {
          if (!$('name').value.trim()) errs.push('Model name is required.');
          if (!$('primaryKey').value.trim()) errs.push('Primary key is required.');
          if (state.layer === 'staging') {
            if (!$('sourceName').value.trim()) errs.push('Source name is required for staging.');
            if (!$('sourceTable').value.trim()) errs.push('Source table is required for staging.');
          } else {
            if (!$('upstream').value.trim()) errs.push('Upstream model is required for ' + state.layer + '.');
          }
        }
        showErrors(errs);
        return errs.length === 0;
      }

      function renderSummary() {
        const upstream = state.layer === 'staging'
          ? $('sourceName').value + '.' + $('sourceTable').value
          : $('upstream').value;
        $('summary').textContent =
          'Layer: ' + state.layer +
          (state.layer === 'mart' ? ' (' + $('martKind').value + ')' : '') +
          '\\nName: ' + $('name').value +
          '\\nPK: ' + $('primaryKey').value +
          '\\nUpstream: ' + upstream;
      }

      function readForeignKeys() {
        const out = [];
        document.querySelectorAll('#fk-list .fk-row').forEach((row) => {
          const col = row.querySelector('[data-fk=column]').value.trim();
          const ref = row.querySelector('[data-fk=references]').value.trim();
          const fld = row.querySelector('[data-fk=field]').value.trim();
          if (col && ref && fld) out.push({ column: col, references: ref, field: fld });
        });
        return out;
      }

      function submit() {
        const upstream = state.layer === 'staging'
          ? [$('sourceTable').value.trim()]
          : $('upstream').value.split(',').map((s) => s.trim()).filter(Boolean);
        const payload = {
          layer: state.layer,
          martKind: state.layer === 'mart' ? $('martKind').value : undefined,
          name: $('name').value.trim(),
          sourceName: state.layer === 'staging' ? $('sourceName').value.trim() : undefined,
          upstream: upstream,
          primaryKey: $('primaryKey').value.trim(),
          foreignKeys: readForeignKeys(),
          incrementalColumn: $('incrementalColumn').value.trim() || undefined,
          partitionColumn: $('partitionColumn').value.trim() || undefined,
          features: {
            generateTests: $('generateTests').checked,
            generateDocs: $('generateDocs').checked,
            incremental: $('incremental').checked,
            enforceNaming: $('enforceNaming').checked
          }
        };
        vscode.postMessage({ type: 'generate', payload: payload });
      }

      // The extension may push validation errors back to us.
      window.addEventListener('message', (event) => {
        const msg = event.data;
        if (msg && msg.type === 'validationFailed') {
          showErrors(msg.errors || []);
        }
      });

      setStep(1);
    })();
  </script>
</body>
</html>`;
}
