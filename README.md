# Rapoarte Moodle · STEP IT Academy Moldova

Rapoartele testelor de pe [mditstep.md](https://mditstep.md), pe cursuri și grupe (cohorte):

- un tabel student × test, care arată media celor mai bune 3 încercări, cea mai bună notă sau numărul de încercări;
- pentru fiecare test, câte încercări are fiecare student și media celor mai bune 3 rezultate (cine are mai puțin de 3 apare cu bară hașurată și „2 din 3”);
- numărul total de încercări la toate testele cursului;
- fișa fiecărui student, cu toate notele;
- administrare: suspendarea sau reactivarea unui cont, scoaterea din cohortă, ștergerea contului, ștergerea cohortei, fiecare cu confirmare;
- export CSV pentru Excel;
- comutatorul „Doar Zona Nord (BACN…)”, pornit implicit, pe paginile cursurilor și pe pagina Cohorte. Prefixul se schimbă în `CFG.zone` din `app.js`.

Pe pagina de autentificare, animația din fundal (`fx.js`) arată încercările care urcă spre pragul de 70 de puncte. Cele care trec de prag se aprind în auriu și se leagă între ele. Dacă sistemul cere mișcare redusă, animația stă pe loc.

## Aplicația de telefon și evoluția

- Site-ul se instalează ca aplicație (PWA): Chrome → „Instalează aplicația”. `sw.js` păstrează pe telefon doar fișierele site-ului, niciodată răspunsurile din Moodle.
- „Cine a avansat” compară începutul și sfârșitul unei săptămâni (luni–duminică). Se calculează din data la care s-a terminat fiecare încercare, cu pragurile de acum.
- Orice grafic se salvează ca imagine PNG, implicit fără numele studenților.

## Cum funcționează

Site-ul e static (HTML, CSS, JavaScript) și vorbește direct cu Moodle prin REST API.

- Te autentifici cu contul Moodle. Parola merge direct la `mditstep.md/login/token.php`, iar site-ul nu o păstrează.
- Tokenul primit stă doar în `sessionStorage`, cât e deschisă fila. „Ieșire” sau 30 de minute fără activitate îl șterg din browser.
- În acest repo nu se salvează nicio parolă, niciun token și nicio notă.
- Pragurile de promovare modificate pe pagină se păstrează în `localStorage`, pe acel browser.

## Configurarea din Moodle (făcută pe 08.12.2026)

Administrare site → Server → Web services:

1. **External services** → serviciul **Rapoarte Step IT**, nume scurt `step_rapoarte`, activ, *Authorised users only*. Utilizatorul autorizat: Ion Ilco.
2. **Funcțiile serviciului**:
   - `core_webservice_get_site_info`
   - `core_course_get_courses`, `core_course_get_contents`
   - `core_enrol_get_enrolled_users`
   - `core_cohort_search_cohorts`, `core_cohort_get_cohorts`, `core_cohort_get_cohort_members`
   - `core_cohort_delete_cohort_members`, `core_cohort_delete_cohorts`
   - `core_user_get_users_by_field`, `core_user_update_users`, `core_user_delete_users`
   - `mod_quiz_get_quizzes_by_courses`, `mod_quiz_get_user_quiz_attempts`
   - `tool_mobile_call_external_functions`, care trimite multe apeluri într-o singură cerere
   - `core_grades_get_gradeitems`, care deocamdată nu e folosită
3. **Manage tokens** → token pentru Ion Ilco, serviciul Rapoarte Step IT, valabil până la **31.08.2027**.

Moodle nu creează automat tokenuri pentru administratorii site-ului, de aceea tokenul se creează manual. Când expiră, la autentificare apare mesajul „Contul nu are un token valabil…”. Atunci creezi unul nou în Manage tokens, pentru același utilizator și serviciu.

## Setări în `app.js`

La începutul fișierului, în `CFG`:

- `defaultPass: 70`: pragul de promovare implicit;
- `passOverrides`: praguri diferite, de exemplu `'3|Test Final GMetrix V1': 67.3`;
- `courseColors`: culorile cursurilor, din DESIGN.md;
- `idleMinutes: 30`: după cât timp fără activitate ieși automat.

## Publicare

GitHub Pages → Settings → Pages → *Deploy from a branch* → `main` / `(root)`.
