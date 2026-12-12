# Diář pro salony

Jednoduchý diář a objednávání pro menší salony.

- `/` – aplikace pro salon (přihlášení, klienti, kalendář, služby, nastavení)
- `/s/<adresa-salonu>` – veřejná stránka, kde si klienti pošlou žádost o termín
- `supabase/schema.sql` – databáze, zabezpečení a funkce pro objednávání

Technika: statické stránky na **Vercelu** + databáze a přihlášení **Supabase**. Žádný build, žádné npm.

## Nasazení krok za krokem

### 1. Projekt ve Vercelu
1. vercel.com → **Add New… → Project** → vyberte repozitář `diar-pro-salony` → **Import**.
2. Framework Preset: **Other**. Nic dalšího neměňte → **Deploy**.
3. Stránka teď ukáže „Aplikace ještě není propojená s databází“. To je v pořádku.

### 2. Databáze Supabase (přímo z Vercelu)
1. Ve Vercelu otevřete projekt → záložka **Storage** → **Create Database** → **Supabase** → pokračovat.
2. Region zvolte **Frankfurt (eu-central-1)** – data zůstanou v EU.
3. Připojte databázi k projektu `diar-pro-salony` (všechna prostředí). Vercel sám doplní proměnné `NEXT_PUBLIC_SUPABASE_URL` a `NEXT_PUBLIC_SUPABASE_ANON_KEY`.

### 3. Založit tabulky
1. Ve Storage klikněte na Supabase → **Open in Supabase**.
2. Vlevo **SQL Editor → New query**, vložte celý obsah souboru `supabase/schema.sql` → **Run**. Má skončit „Success“.
3. Stejně spusťte i `supabase/002_upozorneni.sql` (zvoneček, živá upozornění, zprávy od správce).

### 4. Nastavit přihlašování v Supabase
**Authentication → URL Configuration**
- *Site URL*: adresa aplikace, např. `https://diar-pro-salony.vercel.app` (později vlastní doména)
- *Redirect URLs*: přidejte stejnou adresu s `/**` na konci

**Authentication → Sign In / Providers → Email**: nechte zapnuté. „Confirm email“ doporučuji nechat zapnuté.

E-maily (potvrzení účtu, nové heslo) Supabase zatím posílá ze svého testovacího odesílatele, který má nízký denní limit. Před ostrým provozem nastavte vlastní SMTP (**Authentication → Emails → SMTP Settings**), např. přes Brevo nebo e-mail vaší domény.

### 5. Znovu nasadit
Vercel → **Deployments** → u posledního nasazení **⋯ → Redeploy**. Teď by se měla ukázat přihlašovací obrazovka.

### 6. První salon
1. Na adrese aplikace klikněte **Nový salon – registrace**, zadejte e-mail salonu a heslo.
2. Potvrďte e-mail, přihlaste se, vyplňte název salonu a adresu objednávkové stránky.
3. Přidejte služby, otevírací dobu, pauzy – a odkaz z Nastavení dejte klientům.

### Až budou salony platit
- **Supabase**: na bezplatném tarifu se projekt po týdnu bez provozu uspí. S platícími salony přejděte na placený tarif.
- **Vercel**: bezplatný tarif Hobby je jen pro nekomerční použití. S platícími salony přejděte na Pro.
- Když nechcete, aby se kdokoli registroval sám: Supabase → **Authentication → Sign In / Providers → Allow new users to sign up** vypnout. Nové salony pak zakládáte vy (Authentication → Users → Add user) a salon si po přihlášení vyplní název.

### Zastavit salon (neplatí)
Supabase → **Table Editor → salons** → u salonu `active` = `false`. Objednávková stránka přestane fungovat, salon se do diáře dál přihlásí a data mu zůstanou.

## Bezpečnost
- Každý salon vidí jen svá data (Row Level Security v `schema.sql`).
- Veřejná stránka vidí jen název salonu, služby s „Online“, otevírací dobu a obsazené časy – žádná jména ani telefony.
- Do Vercelu nikdy nedávejte `service_role` klíč jako veřejnou proměnnou.

## Zprávy od správce (zvoneček)
Supabase → **Table Editor → announcements → Insert row**: vyplňte `title` (nadpis) a `body` (text).
`salon_id` nechte prázdné = zpráva pro všechny salony, nebo vyberte jeden salon. Salony ji uvidí hned ve zvonečku.

## Dárkové poukázky a online platby (GoPay, Comgate)

Každá firma má vlastní smlouvu s GoPay nebo Comgate a v diáři (Nastavení → Poukázky) vyplní své přístupové údaje.
Peníze jdou přímo firmě. Hesla k branám ukládá jen server a jsou šifrovaná.

Proměnné prostředí ve Vercelu (jen na serveru, nikdy s předponou NEXT_PUBLIC_):
- `SUPABASE_SERVICE_ROLE_KEY` (nebo `SUPABASE_SECRET_KEY`): obvykle už doplnila integrace Supabase
- `PAY_ENC_KEY` (nepovinné): klíč pro šifrování hesel k branám. Když chybí, odvodí se ze `SUPABASE_JWT_SECRET` / service klíče. Po spuštění už neměnit, jinak se uložené údaje k branám musí zadat znovu.
- `APP_URL` (nepovinné): veřejná adresa webu, např. `https://diarko.cz`

GoPay posílá výsledek platby na adresu, kterou diář předá u každé platby. U Comgate musí firma v portálu vyplnit
URL pro předání výsledku platby `https://<váš-web>/api/pay-notify?p=comgate` (diář ji v nastavení ukáže).
Nedokončené platby se navíc dohledají při otevření stránky Poukázky.

Databáze: `supabase/005_poukazky.sql` a `supabase/007_gopay_comgate.sql`.
