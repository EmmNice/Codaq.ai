/**
 * Codaq's own Opengrep rules (written for Codaq; Semgrep's registry rules may not be used in a
 * hosted service under their licence). Data-flow-aware checks that regexes can't do well.
 */
export const OPENGREP_RULES = `
rules:
  - id: codaq.sqli-template
    languages: [javascript, typescript]
    severity: ERROR
    message: SQL query built from request data with a template string.
    metadata:
      category: injection
      fix: "Use placeholders ($1, $2) and pass the values as parameters."
    patterns:
      - pattern-either:
          - pattern: $DB.$Q(\`...\${$REQ.$A.$B}...\`, ...)
          - pattern: $DB.$Q(\`...\${$REQ.$A.$B}...\`)
          - pattern: $DB.$Q("..." + $REQ.$A.$B + ..., ...)
          - pattern: $DB.$Q("..." + $REQ.$A.$B, ...)
      - metavariable-regex:
          metavariable: $Q
          regex: '^(query|execute|raw|exec|all|get|run|prepare|unsafe)$'
      - metavariable-regex:
          metavariable: $A
          regex: '^(query|params|body|headers|cookies)$'

  - id: codaq.sqli-python
    languages: [python]
    severity: ERROR
    message: SQL query built with an f-string or % formatting.
    metadata:
      category: injection
      fix: "Use placeholders and pass parameters: cursor.execute('... WHERE id = %s', (id,))."
    pattern-either:
      - pattern: $C.execute(f"...")
      - pattern: $C.execute("..." % $X)
      - pattern: $C.execute("..." + $X)
      - pattern: $C.execute("...".format(...))

  - id: codaq.command-injection
    languages: [javascript, typescript]
    severity: ERROR
    message: Shell command built from request data.
    metadata:
      category: injection
      fix: "Use execFile/spawn with an argument array and validate the input."
    pattern-either:
      - pattern: require("child_process").exec(\`...\${$REQ.$A.$B}...\`, ...)
      - pattern: $CP.exec(\`...\${$REQ.$A.$B}...\`, ...)
      - pattern: $CP.execSync(\`...\${$REQ.$A.$B}...\`, ...)
      - pattern: exec(\`...\${$REQ.$A.$B}...\`, ...)
      - pattern: execSync(\`...\${$REQ.$A.$B}...\`, ...)

  - id: codaq.eval-request
    languages: [javascript, typescript]
    severity: ERROR
    message: Code from the request is executed.
    metadata:
      category: injection
      fix: "Never eval request data; parse it with JSON.parse and validate."
    pattern-either:
      - pattern: eval($REQ.$A.$B)
      - pattern: new Function(..., $REQ.$A.$B)
      - pattern: vm.runInNewContext($REQ.$A.$B, ...)

  - id: codaq.reflected-xss
    languages: [javascript, typescript]
    severity: ERROR
    message: Request data is written into an HTML response without escaping.
    metadata:
      category: xss
      fix: "Escape the value or return JSON; never interpolate request data into HTML."
    pattern-either:
      - pattern: $RES.send(\`...<...\${$REQ.$A.$B}...\`)
      - pattern: $RES.send("<..." + $REQ.$A.$B + ...)
      - pattern: $RES.write(\`...<...\${$REQ.$A.$B}...\`)

  - id: codaq.path-traversal
    languages: [javascript, typescript]
    severity: ERROR
    message: A file path comes from the request.
    metadata:
      category: injection
      fix: "Look files up by id, or resolve the path and check it stays inside an allowed folder."
    pattern-either:
      - pattern: fs.readFile($REQ.$A.$B, ...)
      - pattern: fs.readFileSync($REQ.$A.$B, ...)
      - pattern: $RES.sendFile($REQ.$A.$B, ...)
      - pattern: fs.readFile(path.join(..., $REQ.$A.$B, ...), ...)
      - pattern: fs.readFileSync(path.join(..., $REQ.$A.$B, ...), ...)
      - pattern: $RES.sendFile(path.join(..., $REQ.$A.$B, ...), ...)
      - pattern: $RES.sendFile(path.resolve(..., $REQ.$A.$B, ...), ...)
      - pattern: $RES.download(path.join(..., $REQ.$A.$B, ...), ...)

  - id: codaq.ssrf
    languages: [javascript, typescript]
    severity: WARNING
    message: The server fetches a URL that comes from the request.
    metadata:
      category: injection
      fix: "Only fetch URLs on an allow-list, and block private network addresses."
    pattern-either:
      - pattern: fetch($REQ.$A.$B, ...)
      - pattern: fetch($REQ.$A.$B)
      - pattern: axios.get($REQ.$A.$B, ...)
      - pattern: axios.get($REQ.$A.$B)

  - id: codaq.jwt-no-verify
    languages: [javascript, typescript]
    severity: ERROR
    message: JWT signature checks are disabled.
    metadata:
      category: auth
      fix: "Verify tokens with jwt.verify(token, secret, { algorithms: ['HS256'] })."
    pattern-either:
      - pattern: 'jwt.verify($T, $K, {..., algorithms: [..., "none", ...], ...})'
      - pattern: 'jwt.verify($T, $K, {..., ignoreExpiration: true, ...})'

  - id: codaq.weak-random-token
    languages: [javascript, typescript]
    severity: WARNING
    message: Math.random() used for a token, code or password.
    metadata:
      category: crypto
      fix: "Use crypto.randomInt / crypto.randomBytes for codes and tokens."
    patterns:
      - pattern: $X = <... Math.random() ...>
      - metavariable-regex:
          metavariable: $X
          regex: '(?i).*(token|otp|code|secret|password|reset|session|nonce).*'

  - id: codaq.open-redirect
    languages: [javascript, typescript]
    severity: WARNING
    message: Redirects to an address taken from the request.
    metadata:
      category: exposure
      fix: "Only redirect to your own paths or to an allow-list."
    pattern: $RES.redirect($REQ.$A.$B)

  - id: codaq.flask-debug
    languages: [python]
    severity: ERROR
    message: Flask debug mode lets anyone run code on the server.
    metadata:
      category: config
      fix: "Remove debug=True in production."
    pattern: $APP.run(..., debug=True, ...)
`;
