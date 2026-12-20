# Tickory voor Android

De Android-app van Tickory: de web-app van je eigen server in een eigen app, met **herinneringen als melding**, ook als
de app dicht is en ook zonder internet. Zonder Google Play, zonder Firebase, zonder trackers of statistieken.

De app haalt je taken en herinneringen op bij je server en zet ze als alarmen op het toestel zelf. Daardoor gaat een
herinnering ook af als de server even niet bereikbaar is. Met de **widgets** (vanaf versie 0.3.0) zie je je taken op het
startscherm en vink je ze daar af; zie [Widgets](#widgets).

## Installeren op een telefoon

1. Zet het APK-bestand (`tickory-<versie>.apk`) op de telefoon, bijvoorbeeld door het te downloaden van de releasepagina.
2. Open het bestand. Android vraagt de eerste keer of de app waarmee je het opent (je browser of bestandsbeheer)
   **onbekende apps mag installeren**: sta dat toe en ga terug. Dit hoeft maar één keer.
3. Open Tickory, vul het **adres van je server** in (bijvoorbeeld `https://taken.voorbeeld.nl` of
   `http://192.168.1.10:8787`) en log in.
4. Sta **meldingen** toe als de app daarom vraagt.

Bijwerken gaat vanzelf: de app werkt zichzelf bij naar de versie van je server (zie [Zichzelf bijwerken](#zichzelf-bijwerken)).
Met de hand kan ook: installeer de nieuwe APK over de oude heen; je gegevens blijven staan. Dat kan alleen als beide met dezelfde
sleutel zijn ondertekend (zie [Ondertekenen](#ondertekenen)). Android 8 of nieuwer is nodig.

## Welke toestemmingen, en waarom

| Toestemming | Waarvoor |
|---|---|
| Internet | De server bereiken. |
| Meldingen (Android 13+, je wordt erom gevraagd) | De herinneringen tonen. |
| Starten na opstarten van het toestel | Android wist alarmen bij uitschakelen; de app zet ze na het opstarten opnieuw. |
| Exacte alarmen | Een herinnering op de minuut laten afgaan, ook in de slaapstand. Op Android 13+ staat dit vast aan; op Android 12 kun je het uitzetten. |
| Schermvullende meldingen (`USE_FULL_SCREEN_INTENT`; vanaf Android 14 zet je dit zelf aan, de app wijst de weg), scherm aanzetten (`WAKE_LOCK`) en trillen (`VIBRATE`) | De pop-up van een [losse herinnering](https://wnijhof.github.io/tickory/nl/handleiding/losse-herinneringen.html): het scherm gaat aan en de herinnering komt over het hele scherm, ook als de telefoon vergrendeld is (`reminders/AlertAlarm.kt`, `AlertPopupActivity.kt`). |
| Weergeven vóór andere apps (`SYSTEM_ALERT_WINDOW`, optioneel; de app vraagt er alleen om als je het kiest) | De pop-up meteen tonen terwijl je de telefoon gebruikt, in plaats van als melding bovenaan. |
| Apparaten in de buurt (alleen Android 17+, je wordt erom gevraagd) | Android 17 laat een app pas bij adressen op je thuisnetwerk na deze toestemming. De app vraagt hem alleen als je server thuis staat (`192.168.…`, `nas.local`), en gebruikt hem alleen om die server te bereiken. |
| Locatie: nauwkeurig en "altijd toestaan" (de app vraagt er pas om als je zelf een herinnering op een plek maakt of de locatiecontrole aanzet, met uitleg vooraf) | Merken dat je ergens aankomt of weggaat, ook als de app dicht is. De positie blijft op het toestel; zie [Herinneringen op een plek](#herinneringen-op-een-plek). |
| Netwerkstatus en wakker blijven | Voor het verversen op de achtergrond: alleen met verbinding, en het werk afmaken voordat het toestel weer slaapt. Komt mee met WorkManager. |
| Apps installeren (`REQUEST_INSTALL_PACKAGES`) en bijwerken zonder vraag (`UPDATE_PACKAGES_WITHOUT_USER_ACTION`) | Zichzelf bijwerken naar de versie van je server; zie [Zichzelf bijwerken](#zichzelf-bijwerken). Alleen Tickory zelf, met dezelfde sleutel. Android vraagt de eerste keer "Apps van deze bron toestaan". |

De widgets vragen **geen extra toestemming**: ze doen zelf geen netwerkverkeer; het afvinken en verversen loopt via dezelfde
WorkManager-taak als de herinneringen. Het kleine venster "Taak toevoegen" ook niet: het toevoegen gaat via die taak, en alleen
de voorvertoning tijdens het typen vraagt de server zelf wat de tekst wordt (zie [Het kleine venster](#het-kleine-venster-taak-toevoegen)). Het kleine venster "Taak toevoegen" ook niet: het toevoegen gaat via die taak, en alleen
de voorvertoning tijdens het typen vraagt de server zelf wat de tekst wordt (zie [Het kleine venster](#het-kleine-venster-taak-toevoegen)).

De app vraagt geen toegang tot contacten, bestanden, camera of microfoon, en alleen tot locatie als je zelf herinneringen op een plek gebruikt. Ook voor bijlagen niet voor bestanden en camera: een bestand kiezen doet de kiezer van Android (die geeft de app alleen de gekozen bestanden), een foto maken doet de camera-app van het toestel (de foto komt in een eigen bestand in de cache van Tickory, via een FileProvider), en een bijlage opslaan laat Android je een plek kiezen.

## Herinneringen op een plek

"Herinner me als ik bij Thuis aankom of vertrek." De plaatsen en herinneringen maak je in de web-app (Instellingen › Plaatsen); de app doet het bewaken. **De positie van het toestel verlaat het toestel nooit**: de server kent alleen de plaatsen die je zelf aanmaakt, en de app vergelijkt de positie er zelf mee.

### Wat is gekozen, en waarom

Zonder Google Play-services bestaat de Fused Geofencing API niet, dus de app doet het zelf met de gewone `LocationManager` van Android. Onderzocht en gekozen:

| Onderdeel | Keuze | Reden |
|---|---|---|
| Bron van posities | `LocationManager` met een `PendingIntent` naar `GeoReceiver`: de **passieve** bron en de **netwerk**bron | Passief kost niets (posities die andere apps al laten bepalen); netwerk (wifi en mobiel) is zuinig. Een `PendingIntent` blijft bij Android staan als de app dicht is |
| GPS | Niet continu. Alleen eenmalig door het zekerheidsnet, en als aanvraag (minstens elke 5 minuten) op toestellen zonder netwerkbron | Continue GPS leegt de batterij; de straal (minimaal 100 m) heeft geen centimeters nodig |
| Frequentie | `GeoPolicy.cadence`: afstand tot de rand van de dichtstbijzijnde plaats gedeeld door 20 m/s, begrensd op 1 tot 20 minuten, met een minimale verplaatsing van 25 tot 1500 m. Wordt bijgesteld na elke positie | Ver weg zelden kijken, dichtbij vaker |
| Zekerheidsnet | WorkManager, elk kwartier (zonder netwerkvoorwaarde), en alleen zolang er iets te bewaken valt. Gebruikt wat Android als laatste weet; vraagt alleen een verse positie (netwerk, dan GPS, 25 s) als de laatste te oud is voor de afstand tot een plaats (`GeoPolicy.needActiveFix`) | Vangt op wat de aanvragen missen: een merk dat de app afknijpt, een kwijtgeraakte aanvraag, een toestel zonder netwerklocatie |
| Herstel | Na opstarten, update van de app, andere tijdzone of klok (zonder op een positie te wachten), bij het openen van de app en na elke verversing van de gegevens | Bij Android staan de aanvragen na een herstart niet meer |
| Beslissen | Zuivere Kotlin (`core/Geofence.kt`, `Geo.kt`, `GeoPolicy.kt`, `GeoReminders.kt`), met veel tests | Alles wat zonder toestel kan, is zo te testen |

De regels (`Geofence.evaluate`): binnen zodra de afstand tot het midden hooguit de straal is; weggegaan pas als de afstand min de onzekerheid van de bepaling nog een marge buiten de straal ligt (een kwart van de straal, minimaal 50 m). In de band daartussen verandert niets, dus **GPS-ruis rond de rand geeft één melding en geen reeks**. Een bepaling slechter dan 250 m, uit de toekomst, ouder dan tien minuten, niet nieuwer dan de vorige, of die in korte tijd sneller dan 140 m/s verspringt, telt niet. Een bepaling die onzekerder is dan de plaats groot is (en minstens 100 m), kan niet bewijzen dat je binnen bent. Van een plaats die we nog niet kennen (of waarvan we twaalf uur niets weten, of die van plek of straal is veranderd), leggen we alleen vast of je er binnen bent, zonder melding. Na een melding volgt de tegenovergestelde pas na twee minuten. Elke gebeurtenis geeft één melding; de volgende aankomst of het volgende vertrek een nieuwe. Niet voor een afgevinkte of verwijderde taak.

De melding gebruikt hetzelfde kanaal en dezelfde knoppen (Voltooien, Over 10 minuten, Over 1 uur) als de tijdherinneringen; uitstellen brengt dezelfde tekst terug.

### Toestemmingen

`ACCESS_FINE_LOCATION`, `ACCESS_COARSE_LOCATION` en `ACCESS_BACKGROUND_LOCATION`. De app vraagt er **alleen** om nadat de gebruiker zelf de eerste herinnering op een plek maakt of de locatiecontrole aanzet bij Plaatsen, en legt eerst uit waarom (alleen op het toestel, geen Google-diensten, weinig batterij). Daarna: nauwkeurige locatie (alleen "bij benadering" is te grof voor een plaats en wordt zo uitgelegd), dan een tweede uitleg en "Altijd toestaan" (op Android 11 en nieuwer brengt Android de gebruiker daarvoor naar het instellingenscherm van de app). Weigert de gebruiker, dan gaat de controle uit en onthoudt de app dat, zodat de web-app "Instellingen openen" kan aanbieden in plaats van steeds dezelfde vraag; zonder "Altijd toestaan" werkt het alleen terwijl de app open staat. Uitzetten kan altijd, bij Plaatsen; de toestemming intrekken in de instellingen van Android ook. "Gebruik mijn huidige positie" (bij een nieuwe plaats) vraagt alleen de gewone locatietoestemming, na een tik.

### Hoe nauwkeurig, en hoe zuinig

- **Nauwkeurigheid.** Buiten geeft GPS enkele meters tot tientallen meters; de netwerkbron in een stad tientallen tot een paar honderd meter; binnen of tussen hoge gebouwen kan elke bron enkele honderden meters ernaast zitten. Daarom is de kleinste straal 100 m en is 150 m de standaard. Een grotere straal gaat eerder af, maar ook als je er net langs loopt.
- **Vertraging.** De melding komt zodra de app een positie heeft waaruit blijkt dat je binnen of buiten bent. Dichtbij een rand vraagt de app elke minuut, ver weg hooguit elke twintig minuten, en het zekerheidsnet kijkt elk kwartier: reken op een paar minuten, niet op seconden. Met de auto door een kleine plaats rijden geeft vaak geen melding.
- **Batterij.** Geen continue GPS, geen voorgronddienst. Zonder herinnering op een plek, of als de gebruiker de controle uitzet, is er niets aangevraagd en niets ingepland. In de slaapstand (Doze) levert Android geen posities zolang het toestel stilligt; zodra het beweegt, komen ze weer. Hoeveel stroom het in de praktijk kost, is **nog niet gemeten**.

### Beperkingen

- Strenge batterijbesparing van sommige merken (Xiaomi, Huawei, OnePlus, Samsung, Oppo en andere) kan de aanvragen en het zekerheidsnet stilleggen. Zet Tickory op *Onbeperkt* en haal hem uit "slapende apps"/"optimaliseren".
- Toestellen **zonder GPS** hebben alleen een grove positie via netwerken (ruimere straal kiezen). Toestellen **zonder Google-diensten** hebben soms helemaal geen netwerklocatie (er is dan een eigen netwerklocatiedienst voor nodig); de app vraagt dan GPS met minstens vijf minuten ertussen en gebruikt het zekerheidsnet, wat meer batterij kost.
- Zonder "Altijd toestaan" levert Android op de achtergrond slechts af en toe een positie of geen; dat is te zien bij Plaatsen.
- Een inlogpagina vóór de server of een server die lange tijd niet bereikbaar is, laat de herinneringen op een plek werken met de laatst bekende gegevens (zoals bij tijdherinneringen).

### Handmatig testen op een toestel

Zonder emulator is dit alleen op een toestel te controleren. Zet de app op een telefoon, log in, maak twee plaatsen (Thuis, en een tweede op ongeveer 500 m) en twee taken met een herinnering ("bij aankomst" bij Thuis, "bij vertrek" bij Thuis):

1. **Eerste keer.** Maak de eerste herinnering op een plek: eerst komt de uitleg van de app, dan Android's vraag om nauwkeurige locatie, dan de uitleg en "Altijd toestaan". Annuleren of weigeren laat de controle uit, zonder nieuwe vragen. Controleer onder Plaatsen: *Locatiecontrole staat aan*, laatste controle, afstand tot je plaatsen. *Controleer nu* verandert de afstand.
2. **Wandelen.** Loop met het scherm uit en de app dicht van Thuis weg: binnen enkele minuten na het passeren van de rand (straal plus marge) komt "Je bent vertrokken bij Thuis". Loop terug: "Je bent aangekomen bij Thuis". Eén melding per keer; blijf een tijd rond de rand lopen om te zien dat het niet herhaalt.
3. **Rijden.** Rij van Thuis naar de tweede plaats en terug; noteer hoe laat de melding komt ten opzichte van het passeren van de rand, en of een snel passeren gemist wordt.
4. **Al op de plek.** Maak een herinnering "bij aankomst" terwijl je thuis bent: er komt **geen** melding; ga weg en kom terug: dan wel.
5. **Slaapstand.** Leg de telefoon een uur stil (Doze), loop dan weg: komt de melding zodra je beweegt?
6. **Opnieuw opstarten.** Start de telefoon opnieuw op, zonder de app te openen, en loop weg: komt de melding? (Het zekerheidsnet en de aanvragen zijn na het opstarten hersteld.)
7. **Batterijbesparing.** Zet Tickory op *Optimaliseren* en herhaal 2; noteer wat het merk doet.
8. **Afvinken en uitzetten.** Vink de taak af: geen melding meer. Zet de locatiecontrole uit: Instellingen › Apps › Tickory › Rechten laat het niet langer gebruikt zien; geen meldingen meer.
9. **Batterij.** Laat een dag draaien met een herinnering op een plek; bekijk Instellingen › Batterij › Tickory.

## Zichzelf bijwerken

De app werkt zichzelf stil bij naar de versie van de server (`update/AppUpdater.kt`, de regels in `core/AppUpdate.kt`), zodat niemand
op een oudere app blijft hangen die niet goed meer met de server samenwerkt. De web-app in de WebView werkt zichzelf al bij
(`client/core/appUpdate.js`); dit gaat over de app eromheen (herinneringen, widgets, de kleine vensters).

- **Wanneer.** Na elke verversing op de achtergrond (`SyncWorker`, gelukt of niet) vraagt de app hooguit eens per half uur
  `GET /api/v1/version`. Is de versie van de server nieuwer dan de app, dan volgt een poging. De app volgt de server, niet de
  nieuwste release op GitHub.
- **Waar vandaan.** `GET /api/v1/app/android` op de eigen server, met het token, zonder omleidingen. De server haalt de APK van zijn
  eigen versie één keer bij de GitHub-release en houdt hem in het geheugen (`server/updateCheck.ts`); de telefoon praat zo niet met
  GitHub. Met `UPDATE_CHECK=0` op de server geeft die 404 en werkt de app zichzelf niet bij.
- **Controle.** Alleen als het bestand Tickory is (`applicationId`), precies de versienaam en versiecode van de server heeft, nieuwer
  is dan de app en **dezelfde handtekening** heeft (SHA-256 van de ondertekenaars). Een andere handtekening (een build van F-Droid,
  een zelfgebouwde app) onthoudt de app per versie en probeert hij niet opnieuw.
- **Installeren.** Met de `PackageInstaller` van Android (`MODE_FULL_INSTALL`, `setRequireUserAction(USER_ACTION_NOT_REQUIRED)` vanaf
  Android 12), alleen als er geen scherm van de app in beeld is (`getMyMemoryState`: niet `VISIBLE` of `FOREGROUND`), want Android
  stopt de app tijdens het bijwerken. Daarna zet `MY_PACKAGE_REPLACED` de alarmen, de locatiecontrole, de widgets en het verversen
  weer klaar, zoals na elke update.
- **Stil of met een tik.** Vanaf Android 12 stil voor een app die zichzelf bijwerkt met `UPDATE_PACKAGES_WITHOUT_USER_ACTION`. Wil
  Android toch iets vragen (Android 8 tot en met 11, of de eerste keer "Apps van deze bron toestaan"), dan geeft de installatie
  `STATUS_PENDING_USER_ACTION` en toont `update/InstallResultReceiver.kt` één melding (kanaal "Updates"); tikken opent het scherm
  van Android. Een oude sessie die nog op een tik wachtte, ruimt de volgende poging op.
- **Mislukt.** Geen APK (de release wordt apart gebouwd en kan na de server komen), geen verbinding of een melding zonder tik: steeds
  langer wachten (een half uur, 2, 6, 24 uur), per versie opnieuw beginnen.
- **Uitzetten bij het bouwen.** `-Ptickory.selfUpdate=false` (`BuildConfig.SELF_UPDATE`), voor een catalogus die zelf de updates levert
  (F-Droid). Een debug-build werkt zichzelf nooit bij.

Alleen op een toestel te controleren: of het echt stil gaat (Android 12 tot en met 17, per merk), de eerste vraag "Apps van deze
bron toestaan", en dat herinneringen en widgets na het bijwerken meteen weer werken.

## Komen de meldingen niet?

- **Meldingen staan uit.** Instellingen › Apps › Tickory › Meldingen: zet ze aan, ook het kanaal *Herinneringen*.
- **Batterijbesparing.** Instellingen › Apps › Tickory › Batterij: kies *Onbeperkt*. Sommige merken (Xiaomi, Huawei,
  OnePlus, Samsung) sluiten apps op de achtergrond extra streng af; zoek dan ook naar *Automatisch starten* of
  *Slapende apps* en zonder Tickory daarvan uit.
- **Exacte alarmen (Android 12).** Instellingen › Apps › Speciale toegang › Wekkers en herinneringen: zet Tickory aan.
  Staat het uit, dan komt de herinnering wel, maar soms enkele minuten later.
- **De app is geforceerd gestopt.** Na *Gedwongen stoppen* geeft Android niets meer door tot je de app weer opent.
- **Niet storen** of een stil profiel houdt het geluid tegen; de melding staat er dan wel.
- **Net ingelogd of een herinnering net gemaakt?** De app ververst direct, daarna elk kwartier en telkens als je hem opent.

## Uitstellen, ochtendoverzicht en avondreview

**Uitstelduur.** De eerste uitstelknop van een herinnering uitstelt zo lang als je in de web-app koos (Instellingen › Algemeen › "Bij uitstellen van een herinnering": 5, 10, 15, 30 minuten, 1, 6, 12 uur of 1 dag; standaard 10 minuten). De tweede knop blijft "In 1 uur" en vervalt als de eerste al een uur is. De duur komt mee met de gewone verversing (`WidgetSnapshot.snoozeMinutes`, `WidgetParser.snoozeMinutesOf`) en staat dus ook zonder verbinding op het toestel.

**Ochtendoverzicht en avondreview** (`core/DailyOverview.kt`, `reminders/DailyOverviewNotifier.kt`). Kies je in de web-app een tijd, dan meldt de app elke dag op die tijd hoeveel taken er vandaag zijn (ochtend, met "over tijd" erbij) of nog over zijn (avond; stil als alles af is). Het is één onnauwkeurig alarm per soort (`setAndAllowWhileIdle`, geen toestemming voor exacte alarmen nodig, Android mag het wat later bezorgen), dat na elke verversing, opstart en tijdwissel opnieuw wordt gezet (`WidgetUpdater.updateAll`) en na het afgaan voor morgen. De melding noemt alleen aantallen, geen taaknamen, en opent Vandaag. Meldingen kunnen per kanaal ("Dagelijks overzicht") worden uitgezet in de instellingen van Android.

## Meldingen bij samenwerken

Wijst iemand je een taak toe, reageert iemand, noemt iemand je met `@`, vinkt iemand je taak af of voegt iemand je toe aan een
project, dan maakt de server een melding (zie hoofdstuk 5d van SPEC.md). In de browser komt die als pushmelding; de app heeft
geen pushdienst (geen Google-diensten) en haalt de meldingen daarom zelf op bij elke verversing (`ApiClient.fetchSnapshot` vraagt
ook `notifications`, `settings` en `comments`; een oudere server die dat weigert, krijgt het verzoek opnieuw zonder).

- *Beslissen* (`core/Inbox.kt`, zonder Android): de eerste keer voor een account worden alle bestaande meldingen als bekend
  vastgelegd zonder iets te tonen (geen stapel oude meldingen na het inloggen). Daarna komt een nieuwe ongelezen melding één
  keer in beeld, als de soort aan staat (`settings.notify_push`, standaard alles behalve "afgevinkt"), de melding hooguit drie
  dagen oud is en de app niet open staat (dan zie je hem in de app zelf); hooguit tien tegelijk. Een melding die in de app of op
  een ander apparaat gelezen is, of verdwenen (taak weg, uit het project gehaald), haalt de app bij de volgende verversing weg.
- *Tonen* (`inbox/InboxNotifier.kt`): een eigen kanaal *Samenwerken* (gewone prioriteit), de zin in de taal van het toestel
  ("Bram heeft je een taak toegewezen"), de taak met het project en het begin van de opmerking, en de knop *Openen*. Een tik
  opent de web-app op `#notification=<id>` (`core/DeepLink.kt`); die zet de melding op gelezen en opent de taak of het project.
- *Bijhouden* (`store/InboxStore.kt`): alleen id's (welke bekend zijn, welke in beeld staan) in `inbox-state.json` in de
  privé-opslag. Afmelden wist het bestand en haalt de meldingen weg; een ander account begint opnieuw.
- *Wanneer:* bij de verversingen die er al zijn (inloggen, openen, elk kwartier met verbinding). De web-app in de app roept
  `remindersChanged()` aan zodra er meldingen bij komen of gelezen worden, zodat het gelezen zijn meteen doorwerkt.
- *Alleen op een toestel te controleren:* of het kanaal en de knop er goed uitzien, of een melding in de slaapstand op tijd
  komt (WorkManager kan een kwartier uitstellen), en hoe merken met strenge batterijbesparing het verversen beperken.

## Inloggen met SSO

Staat op de server inloggen via OpenID Connect aan (zie het README van de repo, "Inloggen met SSO"), dan heeft het inlogscherm
in de app een knop "Inloggen met …".

### Wat is gekozen, en waarom

- **De inlogpagina van de provider opent in de browser van het toestel, niet in de WebView.** In een ingebouwde WebView zou de
  app het wachtwoord bij de provider kunnen meelezen, en Google, Microsoft en andere providers weigeren daar in te loggen. De
  browser opent als Custom Tab als hij dat kent (een venster over de app heen, met de adresbalk van de browser zelf), anders
  gewoon; daarvoor is geen extra bibliotheek nodig (alleen de afgesproken extra `android.support.customtabs.extra.SESSION`). Een
  bijkomend voordeel: ben je in de browser al bij de provider ingelogd, dan hoef je dat niet nog eens.
- **De app opent alleen het startadres op de eigen server.** De web-app vraagt via de brug `openSignIn` om
  `<server>/api/v1/auth/oidc/authorize?state=…` te openen; de server stuurt de browser zelf door naar de provider. De app weet
  dus niet welke provider het is, en een pagina kan de app geen ander adres laten openen (`core/SignInLink.kt`, `allowedStart`).
  De WebView zelf blijft alles buiten de eigen server weigeren, zoals altijd.
- **Terug via `tickory://oidc?code=…`.** Na het inloggen keert de browser terug via die link (intent-filter op het hoofdscherm,
  alleen deze host); de app laadt de web-app opnieuw met `#oidc=<code>` en die wisselt de code in voor een sessie. De code is
  eenmalig, twee minuten geldig en werkt alleen samen met een geheim dat de web-app bij het begin van de poging van de server
  kreeg en in de WebView bewaart. Een andere app die ook `tickory://` claimt en de link onderschept, heeft er dus niets aan; het
  inloggen mislukt dan alleen (zoals PKCE bij RFC 8252). Een fout komt terug als `?error=<CODE>` en staat als melding in de app.
- Een oudere versie van de app (zonder `openSignIn`) zegt dat de app moet worden bijgewerkt.

### Handmatig testen op een toestel

Op een nagebootst Android is getest: het intent-filter, de terugkeer bij een nieuwe en een open app, en dat de brug niets
anders opent dan het startadres (`SignInTest`, `SignInLinkTest`). Alleen op een toestel, met een echte provider (Authentik,
Authelia, Keycloak of Pocket ID achter https):

1. **Inloggen.** Tik op "Inloggen met …": opent een Custom Tab (of de browser) bij de provider? Log in: springt de browser terug
   naar Tickory (of staat er een knop "Terug naar Tickory" die werkt), en ben je ingelogd zonder het wachtwoord van Tickory?
2. **Al ingelogd bij de provider.** Log in de app uit en tik opnieuw op de knop: komt de app meteen terug, zonder inlogscherm
   van de provider?
3. **Annuleren.** Sluit de Custom Tab met de pijl of de terugknop: staat het inlogscherm van de app er nog, en werkt de knop opnieuw?
4. **Koppelen.** Log in met je wachtwoord, ga naar Account, "Inloggen met …", vul het wachtwoord in en koppel: na de provider
   staat de melding "Je account is gekoppeld" in de app.
5. **Andere browser.** Zet een andere standaardbrowser (Firefox, Samsung Internet) en herhaal 1.
6. **App gesloten tijdens het inloggen.** Laat Android de app afsluiten terwijl je bij de provider bent (bijvoorbeeld met
   "Activiteiten niet bewaren" in de ontwikkelaarsopties): komt de app na het inloggen goed terug en ben je ingelogd?
7. **Fout.** Log bij de provider in met een account zonder koppeling: staat de melding "Aan dit account bij de inlogdienst is nog
   geen Tickory-account gekoppeld" in de app?

## Wat de app wel en niet deelt

- De app praat alleen met de server die jij invult. Er zit geen dienst van Google of een ander bedrijf tussen.
- De ingebouwde browser (Android System WebView) stuurt geen statistieken naar Google en gebruikt geen *Safe Browsing*.
- De aanmelding die de app zelf op de achtergrond gebruikt, staat versleuteld op het toestel (sleutel in de Android
  Keystore). De web-app in de WebView bewaart zoals elke browser haar eigen kopie van het token in `localStorage`, in de
  privé-opslag van de app en niet versleuteld; wie het toestel rootet of de gegevens van de app kan lezen, kan die dus ook
  lezen. Niets van de app gaat mee in back-ups naar de cloud of bij het overzetten naar een ander toestel.
- `http://` is alleen toegestaan voor een adres op het eigen netwerk (een privé-IP-adres, een naam als `nas.local` of een naam
  zonder punt) en voor het toestel zelf; daar is de verbinding niet versleuteld maar leest niemand van buiten mee. De app
  waarschuwt als je zo'n adres invult. Een `http://`-adres naar een server op internet weigert de app, ook als dat in een
  oudere versie is ingesteld (dan toont hij het foutscherm met "Serveradres wijzigen"); gebruik daar https.

## Talen

Engels is de standaardtaal (`app/src/main/res/values/strings.xml`), Nederlands staat in `values-nl/strings.xml`. De app
volgt de taal van het toestel: Nederlands als dat in de taalvolgorde van het toestel staat, anders Engels.
Een tekst toevoegen: in beide bestanden; `./gradlew lintDebug` meldt het als er een ontbreekt.

## Bouwen

Nodig: JDK 21 (17 of nieuwer werkt) en de Android SDK met `platforms;android-37.0` en `build-tools;36.0.0`. Zet
`ANDROID_HOME` naar de map van de SDK, of maak `android/local.properties` met `sdk.dir=…`. Gradle komt vanzelf mee.

```sh
cd android
./gradlew testDebugUnitTest   # tests
./gradlew lintDebug           # controle op veelgemaakte fouten
./gradlew assembleDebug       # app/build/outputs/apk/debug/tickory-debug.apk
```

Op Windows: `gradlew.bat` in plaats van `./gradlew`. De versie van de app komt uit `../package.json`
(`0.2.0` wordt versienaam `0.2.0` en versiecode `200`: major × 10000 + minor × 100 + patch).

Gekozen versies, tegen de officiële tabellen gecontroleerd (staan in `gradle/libs.versions.toml`):

| Onderdeel | Versie | Reden |
|---|---|---|
| Gradle | 9.9.2 | De Android Gradle Plugin 9.5 vraagt 9.6.0 of hoger. |
| Android Gradle Plugin | 9.5.3 | Nieuwste. Kotlin 2.4.21 is officieel getest t/m AGP 9.3.1 en Gradle 9.7.0; met deze versies bouwt alles zonder waarschuwingen (ook niet met `--warning-mode all`). Komt er een Kotlin die ze noemt, dan die nemen. |
| Kotlin | 2.4.21 | Laatste stabiele versie. De plugin compileert Kotlin zelf; deze regel kiest alleen de versie. |
| compileSdk / targetSdk | 37 (Android 17) | Hoogste niveau dat de plugin ondersteunt. |
| minSdk | 26 (Android 8) | Meldingskanalen en `java.time` zijn er dan altijd. |

### Tests

De tests draaien op de pc, zonder telefoon. Een deel test de rekenregels (wanneer gaat een herinnering af, ook rond
zomer- en wintertijd); een deel bootst Android na met Robolectric (alarmen, meldingen, de knoppen, opstarten, de
schermen en de brug). Robolectric haalt de eerste keer een bestand van ongeveer 150 MB op.

De widgets hebben eigen tests: welke taken zichtbaar zijn en in welke volgorde (ook rond de tijdzone, middernacht en de zomer-
en wintertijd), de bewaarde gegevens per gebruiker (afmelden, een ander account, herstart), de wachtrij voor afvinken (dubbel
tikken, opnieuw proberen met hetzelfde uuid, weigering, 401, een oudere server), de hele verversing tegen een testserver, het
tekenen van de widgets, het configuratiescherm, het manifest (wat exporteerbaar is) en de leesbaarheid van de kleuren. Die
tests staan in `core/Widget*Test.kt` en `widget/Widget*Test.kt`. Aan de kant van de server en de web-app staan ze in
`server/sync.test.ts` (`if_due`) en `client/core/widgets.test.js`.

Eén test praat met een echte server en draait alleen als je het adres opgeeft:

```sh
# in de map van de repo: een wegwerpserver met een eigen, lege database
DB_PATH=/tmp/tickory-test/todo.db PORT=8795 TODO_ADMIN_USER=test TODO_ADMIN_PASSWORD=test-wachtwoord-1 node server/main.ts
# in android/
TICKORY_TEST_SERVER=http://127.0.0.1:8795 ./gradlew testDebugUnitTest --tests "*RealServerTest*"
```

### Ondertekenen

Android werkt een app alleen bij als de nieuwe APK met **dezelfde sleutel** is ondertekend als de oude. Wie de sleutel
kwijtraakt, kan geen update meer uitbrengen: iedereen moet de app dan verwijderen en opnieuw installeren. Bewaar het
sleutelbestand en de wachtwoorden dus goed, en buiten de repo.

- `assembleDebug` tekent met een wegwerpsleutel van de computer waarop je bouwt. Goed om te proberen, niet om te verspreiden:
  een debug-APK van een andere computer (of van GitHub Actions) kan hem niet bijwerken.
- `assembleRelease` tekent met je eigen sleutel als deze vier omgevingsvariabelen zijn gezet:
  `ANDROID_KEYSTORE_FILE` (pad naar het sleutelbestand), `ANDROID_KEYSTORE_PASSWORD`, `ANDROID_KEY_ALIAS` en
  `ANDROID_KEY_PASSWORD`. Het resultaat is `app/build/outputs/apk/release/tickory-release.apk`.
  Zonder die variabelen komt er `tickory-release-unsigned.apk`; die is zo niet te installeren.
- GitHub Actions (`.github/workflows/android.yml`) bouwt bij een tag `v…` en hangt `tickory-<versie>.apk` aan de
  release. Zet daarvoor de secrets `ANDROID_KEYSTORE_BASE64` (het sleutelbestand als base64), `ANDROID_KEYSTORE_PASSWORD`,
  `ANDROID_KEY_ALIAS` en `ANDROID_KEY_PASSWORD`. **Zonder (alle vier) die secrets mislukt de bouw bij een tag**: er komt nooit
  een debug-APK in een openbare Release. Bij handmatig starten (Run workflow) zonder secrets komt er wel een debug-APK bij de
  run, alleen om te proberen. De bouw leest alleen (`contents: read`); een aparte job hangt de APK aan de release.

## Pictogram vervangen

Het pictogram van de app komt uit dat van de web-app. Na een nieuw logo:

1. Zorg dat `client/icon-maskable-512.png` het nieuwe logo is: vierkant, het hele vlak gevuld (geen doorzichtige
   hoeken) en het beeld binnen de middelste 80%. Op dit moment schrijft `node scripts/make-icons.js` dat bestand.
2. `node android/tools/make-launcher-icons.mjs` maakt daaruit de voorgrond in vijf scherpten
   (`res/mipmap-*/ic_launcher_foreground.png`) en de achtergrondkleur (`res/values/ic_launcher_background.xml`).
3. Twee kleine tekeningen bevatten alleen de vorm van het logo en zijn met de hand gemaakt van het pad in
   `client/icon.svg`. Vervang daarin `android:pathData` (en pas zo nodig de schaal aan):
   - `res/drawable/ic_launcher_monochrome.xml`: het eenkleurige pictogram voor "pictogrammen met thema" (Android 13+);
   - `res/drawable/ic_stat_reminder.xml`: het pictogram in de statusbalk bij een melding (nu een vinkje).

## Hoe het in elkaar zit

- `core/`: zuivere Kotlin zonder Android: het adres controleren, JSON lezen, de planner (`Planner.kt`), de regels rond
  tonen en uitstellen (`ReminderState.kt`) en de verzoeken aan de server (`ApiClient.kt`).
- `reminders/`: alarmen (`AlarmManager`), meldingen en de ontvangers voor alarm, knoppen en opstarten.
- `geo/`: de locatiecontrole voor herinneringen op een plek: aanvragen bij `LocationManager` (`GeoRegistrar`) en de ontvanger, het zekerheidsnet (`GeoScheduler`), de beslissingen en meldingen (`GeoEngine`), de toestemmingen (`GeoPermissionFlow`) en de status voor de pagina. De regels zelf staan als zuivere Kotlin in `core/` (`Geo`, `Geofence`, `GeoPolicy`, `GeoReminders`).
- `sync/`: de aanmelding en het verversen met WorkManager (elk kwartier, alleen met verbinding).
- `store/`: wat de app op het toestel bewaart: het serveradres, het versleutelde token, het plan van de herinneringen, (`WidgetStore`) de gegevens en de wachtrij van de widgets en (`InboxStore`) welke meldingen bij samenwerken bekend zijn.
- `inbox/`: de meldingen bij samenwerken op het toestel (`InboxNotifier`); de regels staan zonder Android in `core/Inbox.kt`.
- `quickadd/`: het kleine venster Taak toevoegen (`QuickAddActivity`) en de melding als een taak niet aankwam (`QuickAddNotifier`); de wachtrij staat in `store/QuickAddStore`, het versturen in `sync/QuickAddSync`, de regels zonder Android in `core/QuickAdd.kt`.
- `widget/`: de widgets: de ontvangers (`Providers.kt`), het tekenen (`ListWidgets`), de regels van de lijst (`WidgetListService`), het scherm om te kiezen wat een widget toont (`WidgetConfigActivity`) en wat een tik doet (`WidgetActions`, `WidgetActionActivity`). De regels van wat er te zien is, staan zonder Android in `core/Widget*.kt`.
- `MainActivity` (de WebView), `SetupActivity` (het serveradres) en `WebBridge`.

**Systeembalken en toetsenbord.** De app tekent tot onder de systeembalken (`enableEdgeToEdge`, verplicht vanaf Android 15) en
geeft de buitenste laag van `MainActivity` zelf ruimte voor de statusbalk, de gebarenbalk of navigatieknoppen, een uitsparing en het
toetsenbord; de randen zijn daarmee verbruikt. De web-app (met op een telefoon haar menubalk onderaan en de ronde knop "+") ziet
daardoor een veilige rand van 0 en zet niets dubbel; onder de gebarenbalk loopt de achtergrond van het venster door, in dezelfde
kleur als de pagina (licht en donker volgens het systeem). Gaat het toetsenbord open, dan wordt de WebView lager en verbergt de
web-app de menubalk, zodat die niet over het invoerveld schuift. `SystemBarsTest` legt dit vast.

**Inloggen** doet de app nooit zelf: `SetupActivity` controleert alleen of het adres een Tickory-server is (`/health`), en het
inlogscherm is dat van de web-app in de WebView, met de tweede stap van tweestapsverificatie (code of herstelcode) erbij. Na het
inloggen geeft de web-app het token door met `setSession`. Verloopt de sessie (standaard 90 dagen zonder gebruik, 365 dagen na
het inloggen) of wordt ze ingetrokken, dan krijgt de app `401`: hij stopt met verversen, de widgets tonen "Log opnieuw in in de
app", en de web-app toont haar inlogscherm. Een link waar de gebruiker op tikt en die buiten de server gaat, geeft de app aan
een andere app (`core/ExternalLink.kt`): webadressen, `mailto:`, `tel:` en `otpauth:`, zodat "Openen in een app op dit
apparaat" bij het aanzetten van tweestapsverificatie de sleutel aan een authenticator-app (Aegis, FreeOTP) geeft; je kunt de
QR-code op je eigen scherm niet scannen. Een back-up downloaden (beheer) kan in de app niet: de WebView kent geen downloads.

De web-app praat met de app via `window.TickoryAndroid`. De brug doet alleen iets als de geladen pagina van de
ingestelde server komt.

| Aanroep | Betekenis |
|---|---|
| `setSession(token)` | Het sessietoken na inloggen; `""` bij afmelden (wist token, alarmen en meldingen). |
| `remindersChanged()` | Taken, herinneringen of meldingen bij samenwerken zijn gewijzigd: meteen verversen, en een halve minuut later nog eens. |
| `widgetsChanged()` | Iets dat in de widgets staat (titel, datum, prioriteit, plek, volgorde, projectnaam) is gewijzigd: hetzelfde verversen; daarna tekenen de widgets zich opnieuw. |
| `notificationStatus()` | JSON-tekst: `{"notifications":bool,"exactAlarms":bool,"batteryOptimized":bool,"appVersion":"…"}`. |
| `requestNotificationPermission()` | Vraagt de toestemming voor meldingen; opent zo nodig de instellingen. |
| `openNotificationSettings()`, `openBatterySettings()` | Openen de instellingen van Android voor deze app. |
| `changeServer()` | Terug naar het instelscherm, na bevestiging. |
| `locationStatus()` | JSON-tekst met de toestand van de locatiecontrole: `enabled`, `precise`, `approximate`, `background`, `servicesOn`, `hasGps`, `needed`, `running`, `declined`, `lastCheckAt`, `lastFixAt`, `accuracy`, `ignored` en `places` (per plaats `distance` in meters en `inside`). Nooit de coördinaten van het toestel. |
| `requestLocationPermission()` | Zet de locatiecontrole aan: uitleg, dan de toestemmingen. Alleen na een tik van de gebruiker aanroepen. |
| `setLocationEnabled(aan)` | Zet de controle aan of uit zonder vragen (uit stopt alles direct). |
| `checkLocationNow()` | "Controleer nu": één verse positie bepalen; de uitkomst staat daarna in `locationStatus()`. |
| `openLocationSettings()` | Opent de instellingen van Android voor locatie of voor deze app. |
| `requestCurrentPosition()` | Bepaalt één keer de positie voor "Gebruik mijn huidige positie"; het antwoord komt als voorval `tickory-position` op `window` (`detail`: `{lat, lon, accuracy}` of `{error}`). De WebView zelf heeft geen locatie. |

Na een toestemmingsvraag of terugkeer uit de instellingen stuurt de app het voorval `tickory-android-status` op
`window`; de web-app kan dan `notificationStatus()` opnieuw opvragen. Een melding en een tik op een taak in een
widget openen de web-app op `<server>/#task=<id>`, een melding bij samenwerken op `<server>/#notification=<id>`. De knop "+" van een widget opent het kleine venster (zie hieronder); alleen zonder aanmelding, of met "Openen in de app" zonder tekst, gaat het naar `<server>/#add` (`#add=today` met vandaag als datum, `#add=<project-id>` in dat project), en met tekst naar `<server>/#share=…` met het project en de dag erbij (`ShareLink.draftFragment`). Alleen veilige tekens komen in zo'n adres (`core/DeepLink.kt`).

**Exporteren:** de web-app geeft tekst (JSON of CSV) via `TickoryAndroid.saveText(naam, type, tekst)` aan de app, die hem in de cache zet (`AttachmentFiles.prepareText`, eigen willekeurige map, hooguit 50 miljoen tekens) en het opslaan-scherm van Android opent; een blob-download werkt in een WebView niet.

**Spraakinvoer:** de microfoonknop in het venster Taak toevoegen roept `TickoryAndroid.startVoiceInput(taal)` aan; de app opent het spraakscherm van Android (`RecognizerIntent`, taal `nl-NL` of `en-US`) en geeft de tekst als gebeurtenis `tickory-voice` terug (`core/VoiceScript.kt`). Tickory vraagt zelf geen microfoontoestemming; de herkenner van het toestel doet dat. `voiceAvailable()` zegt of er een herkenner is (`<queries>` in het manifest); zo niet, dan is er geen knop.

**Tegel "Taak toevoegen"** in de snelle instellingen (`AddTaskTileService`): een tik opent het kleine venster Taak toevoegen (ook vanaf het vergrendelscherm, na ontgrendelen: `unlockAndRun`; het venster zelf toont zich nooit boven een vergrendeld scherm); vanaf Android 14 via een `PendingIntent`, daarvoor via de oude `Intent`-variant.

**Delen naar Tickory:** de app staat in het deelmenu van andere apps voor gewone tekst (`ACTION_SEND`, `text/plain`). Onderwerp en tekst gaan als
`<server>/#share=<base64url van JSON>` naar de web-app (`core/ShareLink.kt`, afgekapt op 300 en 8000 tekens); de web-app (`client/core/share.js`)
maakt er een titel en beschrijving van en opent het venster Taak toevoegen, in de Inbox, voorgevuld. Er wordt niets aangemaakt tot de gebruiker bevestigt.

**Bijlagen** (`MainActivity`, `AttachmentFiles`, `store/ShareStore`, `core/AttachmentName`):

- *Bestanden kiezen.* `onShowFileChooser` opent de kiezer van Android (`ACTION_GET_CONTENT`, meerdere bestanden) met de camera erbij als extra keuze, of alleen de camera als de pagina `capture` vraagt. De camera schrijft naar `cache/camera/` (FileProvider-adres, schrijfrecht alleen voor de camera-app); geeft hij niets terug of wordt er geannuleerd, dan gaat het lege bestand weg. De pagina krijgt altijd een antwoord (ook `null` bij annuleren), een tweede keuze beantwoordt de eerste met `null`, en een pagina van een ander adres dan de server krijgt geen kiezer. Vraagt de pagina om bepaalde soorten bestanden (het importeren uit Todoist: `.zip`, `.csv`, `.json`), dan geeft `core/ChooserTypes.kt` de kiezer die typen mee (`EXTRA_MIME_TYPES`, plus `application/octet-stream`, dat veel bestandsbeheerders voor een zip of CSV gebruiken), met meerdere bestanden tegelijk; `createIntent()` van de WebView neemt alleen het eerste item uit `accept`, en een uitgang als `.zip` is geen type. Voor bijlagen en foto's blijft het zoals het was. Het manifest heeft een `<queries>`-regel voor `IMAGE_CAPTURE` om te zien of er een camera-app is; er is geen camera- of opslagtoestemming.
- *Openen en opslaan.* De brug heeft `openAttachment(id, naam, type)` en `saveAttachment(id, naam, type)` (alleen voor de pagina van de eigen server, alleen veilige id's). De app haalt het bestand zelf op met het token uit de Keystore (`ApiClient.downloadTo`, token in een header, geen omleidingen, hooguit 500 MB, geen half bestand bij een fout) naar `cache/attachments/<willekeurig>/<schone naam>` en geeft het via de FileProvider (alleen die twee mappen, niet exporteerbaar, tijdelijk leesrecht) aan een andere app (`ACTION_VIEW`; html, svg en xml gaan als `text/plain`, zodat een andere app het als tekst toont) of laat de gebruiker met `ACTION_CREATE_DOCUMENT` kiezen waar het komt. De cache wordt bij het opstarten opgeruimd (ouder dan een dag, en alle gedeelde bestanden). Een oudere versie van de app mist deze brugmethoden; `canOpenAttachments()` in `core/android.js` merkt dat en de web-app valt dan terug op de browser.
- *Delen naar Tickory met bestanden.* Het manifest heeft ook `ACTION_SEND` en `ACTION_SEND_MULTIPLE` voor `*/*`. Alleen `content://`-adressen (geen paden op het toestel, niet onze eigen provider), hooguit 20 bestanden, 200 MB per bestand en 400 MB samen, worden naar `cache/share/<token>/<nummer>` gekopieerd (op een achtergronddraad; het eerste laden wacht daarop) en krijgen een willekeurig token van 128 bits. De web-app krijgt `#share=` met tekst, het token en de namen, typen en groottes; de bestanden zelf haalt de pagina op bij `<server>/__tickory_share/<token>/<nummer>`, dat `shouldInterceptRequest` uit de gekopieerde bestanden beantwoordt (alleen GET, alleen voor het adres van de server, tien minuten geldig, altijd `application/octet-stream`, geen cache). Daarna volgt de bevestiging in Taak toevoegen en worden het bijlagen van de nieuwe taak. Is elk gedeeld bestand iets om te importeren (een zip, een CSV met de kolommen `TYPE` en `CONTENT`, of de JSON-export van Tickory; de web-app kijkt naar het begin van het bestand), dan opent in plaats daarvan het venster Importeren uit Todoist met die bestanden (SPEC.md, hoofdstuk 5h); de Android-kant doet daarvoor niets anders.
- *Alleen op een toestel te controleren:* hoe de kiezer en de camera-app van een merk zich gedragen, of de FileProvider-adressen bij elke andere app werken, het deelmenu van echte apps (grote bestanden, veel bestanden), en of `shouldInterceptRequest` ook in alle WebView-versies de `fetch` van de pagina te zien krijgt.

## Widgets

Acht widgets, zonder extra bibliotheken (`AppWidgetProvider`, `RemoteViews` en een `RemoteViewsService`; Glance zou Compose en
meer afhankelijkheden meebrengen voor niets dat we nodig hebben):

| Widget | Wat |
|---|---|
| Vandaag | Opgebouwd als de takenlijst van Todoist: een balk met het beeldmerk (opent de app op het overzicht van de widget: Vandaag, of bij Project of lijst dat project, label of filter; een vast filter opent gewoon de app), de **titel met een pijltje** (opent de keuze van het overzicht) en de ronde "+" (Taak toevoegen); daaronder de groep **Over tijd** met de knop **Herplannen** (een klein venster `RescheduleActivity` met Vandaag, Morgen, Dit weekend, Volgende week, Geen datum en Datum kiezen…, dat de nieuwe datum met behoud van tijdstip en herhaling meteen naar de server stuurt; zonder verbinding zegt het dat het niet lukte) en de kop van de dag, met per taak: cirkel in de kleur van de prioriteit (afvinken), titel, en een tweede regel met subtaken als "af/totaal", herinneringen en opmerkingen met hun aantal, een pictogram voor een beschrijving, datum (groen vandaag, rood te laat, oranje morgen, paars de komende week) met herhaling, deadline, herinnering, labels en rechts het project; een rij "Tik hier om Tickory te openen en meer taken te zien" bij een lange lijst (net als het beeldmerk: de app op dit overzicht), en een lege staat met pictogram ("Geen taken", "Wil je iets toevoegen?"). Een **afgevinkte taak blijft doorgestreept staan** met een volle cirkel tot de server het bevestigt; nog een tik zet hem terug (`WidgetActions.undo`), zolang hij nog in de wachtrij staat. Compact is zoals in Todoist zonder cirkel, met de vlag van de prioriteit; het **tandwiel** in de balk opent de instellingen. Dit gedrag is nagebouwd uit de code van de Todoist-app (REA met JADX: `ItemListAppWidgetClickReceiver`, de rij-opbouw en het kopje) |
| Project of lijst | Zoals Vandaag, maar bij het plaatsen kies je (`WidgetConfigActivity`, met kopjes Standaard weergaven, Projecten, Labels en Filters, en een voorbeeld dat meebeweegt) de Inbox, een label (`label:<id>`), een van de vaste filters van Todoist (Aan mij toegewezen, Aan anderen toegewezen, Prioriteit 1 tot en met 4, Bekijk alles, Geen deadline; `preset:<naam>`), een project, Vandaag, Aankomend of een opgeslagen filter; opnieuw kiezen kan vanaf Android 9. De keuze is een tekst per widget (`WidgetSource`: `today`, `upcoming`, `inbox`, `project:<id>`, `filter:<id>`). Een filter rekent `FilterLang` uit, de filtertaal van de web-app in Kotlin (zonder datums in gewone taal); `src/test/resources/filter-vectors.json` komt uit `scripts/filter-vectors.ts` en `FilterLangVectorsTest` eist dezelfde uitkomsten als de web-app |
| Aankomend | Vanaf morgen veertien dagen, per dag met een kop |
| Notities | Je notities (`NotesWidget`, `WidgetNotes`) als kaartjes in de kleur van de notitie, vastgepinde eerst en dan de laatst gewijzigde: kop, een paar regels zonder Markdown (checklist met ○ en ✓), "1 van 3 gedaan" en "gedeeld". Tik opent de notitie (`note_<id>` via `WidgetActionActivity`), "+" het [kleine venster Notitie toevoegen](#het-kleine-venster-notitie-toevoegen), de kop de notities |
| Productiviteit | Dagelijks, wekelijks en reeks (4×2, te vergroten; thema, weergave, ondoorzichtigheid en "Tikken op de widget" instelbaar in `WidgetStyleActivity`): hoeveel je vandaag en deze week afvinkte tegenover je doelen, en je dagen achter elkaar. De gegevens (`GET /api/v1/stats` en de doelen uit de instellingen) haalt de verversing op de achtergrond erbij, alleen als zo'n widget er is (`ApiClient.fetchProductivity`, bewaard in `widget-stats.json`; de rekenregels staan zonder Android in `core/WidgetStats.kt` en zijn die van `client/core/productivity.js`). Een tik opent het scherm Productiviteit (`#view=productivity`). Er is geen karma in Tickory: de derde rij is de reeks |
| Snelle acties | Vier knoppen (2×2, niet te vergroten): Vandaag, Inbox, Nieuwe notitie en Taak toevoegen, met thema, weergave en ondoorzichtigheid instelbaar (`WidgetStyleActivity`). Alleen vaste intenties naar de app (`WidgetIntents.openView`), geen gegevens |
| Notitie toevoegen | Een knop (1×1 en breder, het woord verdwijnt als hij smal is) die het [kleine venster Notitie toevoegen](#het-kleine-venster-notitie-toevoegen) opent, op dezelfde manier als de knop Taak toevoegen |
| Taak toevoegen | Een knop (1×1 en breder, het woord verdwijnt als hij smal is) die het [kleine venster Taak toevoegen](#het-kleine-venster-taak-toevoegen) opent, in het laatst gekozen project (eerst de Inbox) |

**Uiterlijk en instellingen (lijsten).** Elke lijstwidget heeft, zoals in Todoist: een **voorgestelde stijl** (Aangepast, Standaard, Compact,
Transparant donker, Transparant wit), een **thema** (Dynamische kleur, Zeegroen, Tomaat, Maansteen, Mandarijn, Kale, Bosbes, Lavendel, Framboos, Goud;
`core/WidgetLook.kt`, de kleurwaarden zijn getest), een **weergave** (automatisch, licht, donker),
een **lettergrootte** (klein, normaal, groot), een **ondoorzichtigheid** van 0 tot 100 in stappen van 1, en de **compacte weergave** (de datum
op dezelfde regel als de titel, regels van 24 dp in plaats van 48 dp, koppen van 28 dp, tekst 13sp; `widget_dimens.xml`). Elke lijstwidget kiest zijn overzicht zelf (Inbox, Vandaag, Aankomend, een project of een filter); een tik op de
titel in de widget opent alleen die keuze (`WidgetConfigActivity.EXTRA_CHOOSE_ONLY`). De weergave "automatisch" volgt het toestel op het
moment dat de widget wordt getekend (bij elke verversing), dus niet op het moment dat het toestel omschakelt.

Formaat: minstens 2×2 voor de lijsten (verkleinen tot ongeveer 110×110 dp en vergroten tot 450×600 dp), de knop vanaf 1×1. Zoals in Todoist
verandert het formaat de lettergrootte niet (dat doet alleen de instelling). Licht en donker volgen het systeem (`values` en `values-night`); op Android 12 en
nieuwer volgen achtergrond, tekst en accent het thema van de gebruiker (`values-v31` en `values-night-v31`, de kleuren
`system_neutral1_*` en `system_accent1_*`) en de hoeken die van het systeem; de prioriteitskleuren blijven vast. Elke regel is
minstens 48 dp hoog en de cirkel is 48 dp breed. De cirkel, de titel en de kop hebben een beschrijving voor TalkBack. De teksten
staan in `strings.xml` in beide talen (`lintDebug` controleert dat).

### Het kleine venster Notitie toevoegen

Notities gaan op dezelfde manier als taken: een klein venster over het startscherm (`quicknote/QuickNoteActivity`, zonder WebView), met een titel, de tekst, een knop **Checklist** (zet een regel `- [ ] `), **Vastpinnen**, **Toevoegen** en **Openen in de app**. Het opent vanaf de "+" van de widget Notities, de knop-widget Notitie toevoegen, de knop Nieuwe notitie van Snelle acties, de tegel **Notitie toevoegen** in de snelle instellingen (`AddNoteTileService`) en de snelkoppeling Notitie onder het app-icoon.

- **Toevoegen** zet de notitie in een wachtrij op het toestel (`store/QuickNoteStore`, `files/quicknote/queue.json`, atomair; de regels staan zonder Android in `core/QuickNote.kt`). De gewone verversing (`SyncWorker`) verstuurt hem als commando `note_add` (`sync/QuickNoteSync`, met een vast uuid en een door het toestel bedacht notitie-id: opnieuw proberen maakt hooguit één notitie). Met verbinding duurt dat een paar seconden, anders gaat hij mee zodra die er is; het venster zegt welke van de twee.
- **Niets gaat stil verloren.** Terug of ernaast tikken sluit zonder toe te voegen en bewaart de tekst als concept (en het venster zegt dat, ook de volgende keer). Wat de server weigert, wat veertien dagen wacht en wat niet van deze gebruiker blijkt te zijn, komt als melding met de tekst terug (kanaal en uitleg als bij een taak, `QuickAddNotifier`) en als concept in het venster. Afmelden wist de wachtrij en het concept, met een melding bij wat nog niet verstuurd was.
- **Niet aangemeld**: het venster opent de app op een nieuwe notitie (`#note=new`).
- **Alleen op een toestel te controleren:** hoe het venster zich boven het toetsenbord en de gebarenbalk van een merk gedraagt, en de tegel.

**Gegevens.** De widgets lezen alleen wat op het toestel staat: `widget-cache.json` (open taken, projecten, secties, labels en
het gebruikers-id) en `widget-queue.json` (afgevinkt, nog niet bevestigd) in `files/widgets/`, beide atomair geschreven. De cache
komt uit hetzelfde verzoek als de herinneringen (`SyncWorker`; nu met `projects`, `sections` en `labels`) en wordt ververst bij
inloggen, bij openen van de app, na `remindersChanged()`/`widgetsChanged()`, na een tik in een widget en elk kwartier (de bestaande
WorkManager-taak met netwerkvoorwaarde); `updatePeriodMillis` (30 minuten) en één onnauwkeurig alarm na middernacht tekenen de
widgets opnieuw uit de cache, zonder netwerk. Zonder aanmelding staat er "Log in in de app", bij een verlopen sessie "Log opnieuw
in in de app".

**Wie.** Afmelden en een ander serveradres wissen cache en wachtrij. Een ander token (nieuwe aanmelding) maakt de cache
"ongecontroleerd": de widgets tonen niets en er wordt niets verstuurd, tot de eerstvolgende verversing laat zien van wie de
gegevens zijn; een ander gebruikers-id vervangt alles en gooit de wachtrij weg, hetzelfde id laat de wachtrij staan. In gedeelde
projecten staat alleen wat de server stuurt; is de gebruiker geen lid meer, dan verdwijnt het project bij de volgende verversing.

**Alleen lezen.** De verversing vraagt ook `members` op en onthoudt per project of de gebruiker er **lezer** is (rol `viewer`,
`WidgetProject.readOnly`). Bij een taak uit zo'n project staat geen cirkel (de plek blijft, zodat de regels netjes onder elkaar
staan) en een tik op die plek opent de taak; `WidgetActions.complete` zet zo'n taak ook niet in de wachtrij (een tik uit een
verouderde widget). Weigert de server een afvinkactie toch (`FORBIDDEN`, bijvoorbeeld omdat de eigenaar je net lezer maakte), dan
haalt `WidgetSync` haar uit de wachtrij zoals elke weigering, en brengt de verversing de taak terug. Een server zonder `members`
in het antwoord: geen enkel project telt als alleen lezen.

**Afvinken** (`WidgetActions.complete`, `WidgetSync.flush`):

1. De tik komt als intentie bij `WidgetActionActivity` (geen weergave, sluit meteen). Die zet `{taak, uuid, if_due, gebruiker, tijd}`
   in de wachtrij. Staat de taak er al in (dubbel tikken), dan gebeurt er niets.
2. De taak, en bij een gewone taak ook zijn subtaken, is meteen weg uit alle widgets: wat in de wachtrij staat wordt verborgen.
   Er is niets aan de bewaarde gegevens verzonnen. Bij een **terugkerende taak** kent alleen de server de volgende datum; de taak
   blijft weg tot de verversing na het versturen hem terugbrengt met die datum (de veilige weg, boven zelf doorrekenen).
   `ReminderEngine.onCompletedLocally` laat de herinneringen, het uitstel en de meldingen van de taak meteen vervallen.
3. `SyncWorker` stuurt de wachtrij vóór het ophalen als `task_complete` (hooguit 50 per verzoek). De uitkomst per commando:
   `ok` of welke weigering ook (taak weg, geen lid meer, alleen lezen, ...) haalt de regel uit de wachtrij; een netwerkfout of 5xx laat hem
   staan (opnieuw proberen met hetzelfde uuid, met oplopende pauzes; daarna het kwartierwerk); `401` laat hem staan en markeert de
   sessie als verlopen; wat ouder is dan drie dagen vervalt. Daarna volgt altijd een verversing, zodat de widget laat zien hoe het
   er echt voor staat.
4. **Geen dubbele uitvoering.** Het uuid is per actie en blijft gelijk bij opnieuw proberen; de server voert een uuid één keer uit.
   Bij een terugkerende taak gaat `if_due` (de datum die je zag) mee: heeft de taak intussen een andere datum, omdat de web-app of
   een ander apparaat hem al afvinkte, dan doet de server niets. De web-app stuurt `if_due` zelf ook mee, en de reducer doet
   lokaal hetzelfde. Een oudere server die `if_due` niet kent (`UNKNOWN_ARG`) krijgt dezelfde actie nog eens zonder, met een nieuw uuid.
   Ook **Voltooien in een melding** (`sync/Completer` → `ApiClient.completeTask`) stuurt `if_due` mee: de datum van de taak toen de
   melding verscheen (`PlannedReminder.taskDue`, ook na uitstellen). Een oude melding van een terugkerende taak die intussen al is
   afgevinkt, vinkt zo niet ook de volgende keer af.

**Veiligheid.** Het token blijft in de Keystore; de widgets lezen het niet en geen enkele widget doet zelf netwerkverkeer.
Providers, de lijstservice (`BIND_REMOTEVIEWS`), de tikafhandeling en het middernachtalarm zijn `exported="false"`; alleen
`WidgetConfigActivity` is exporteerbaar (Android moet het starten) en controleert dat het widget-id van een "Project of lijst"-widget
is. Alle intenties zijn expliciet en `FLAG_IMMUTABLE`, op één na: het sjabloon van de lijst (`FLAG_MUTABLE`) moet per regel
worden aangevuld met de taak waarop getikt is (`setOnClickFillInIntent`), anders weet Android niet welke regel het was. Het wijst
naar `WidgetActionActivity` (niet exporteerbaar) en elk id wordt daar gecontroleerd (`Ids.isSafeId`). Er komt geen taakinhoud in
het logboek. Gegevens op het toestel zijn niet versleuteld (net als het plan van de herinneringen); ze staan in de privé-opslag van
de app en niet in back-ups.

**Wat alleen op een echt toestel te controleren is.** Alles hierboven is getest op een nagebootste Android (Robolectric), maar de
emulator kon op de ontwikkelmachine niet starten en er is niets op een telefoon geprobeerd:

- hoe de widgets er per launcher uitzien (Pixel Launcher, Samsung One UI, Xiaomi, ...): hoeken, marges, lettergrootte, de overgang
  tussen klein, middel en groot, en of het formaat aanpassen soepel gaat;
- of een tik op de cirkel zonder flits of animatie van de launcher verloopt (het scherm daarachter heeft geen weergave en sluit meteen);
- de kleuren van Material You bij een ander thema of achtergrond, en hoe donker/licht omschakelt;
- scrollen door een lange lijst en het gedrag van de lijst na het verversen;
- gedrag onder stroombesparing: komt het verversen elk kwartier, en komt een afgevinkte taak aan na een nacht zonder verbinding;
- TalkBack: wat er daadwerkelijk wordt voorgelezen;
- of Android het middernachtalarm op tijd uitvoert (het is onnauwkeurig en mag worden uitgesteld).

**Korte testlijst voor op een toestel**

1. Installeer de APK, log in, plaats **Vandaag**: staan de taken van vandaag en wat te laat is erin, met het goede aantal?
2. Tik op de cirkel van een taak: verdwijnt hij meteen, en staat hij ook afgevinkt in de app en op een andere browser?
3. Zet vliegtuigmodus aan, vink twee taken af in de widget, zet de modus uit: zijn ze binnen een paar minuten afgevinkt op de server?
4. Vink een terugkerende taak af: komt hij terug met de volgende datum (niet twee keer doorgeschoven, ook niet als je dezelfde taak
   in de app aftikt)?
5. Tik op een titel: opent de app bij die taak? Tik op "+": opent het kleine venster Taak toevoegen boven het startscherm (in Vandaag met de knop Vandaag aan)? Zie de testlijst bij [Het kleine venster](#het-kleine-venster-taak-toevoegen).
6. Plaats **Project of lijst** voor een project en voor de Inbox; kies opnieuw via lang indrukken; maak het groot en klein.
7. Wissel donker/licht en (Android 12+) het kleurenthema van je achtergrond: volgt de widget?
8. Wijzig een taak in de app: staat de wijziging binnen een paar seconden in de widget? Verwijder de taak op een andere browser:
   verdwijnt hij uit de widget na een paar minuten?
9. Log uit in de app: staat er "Log in in de app" en is er geen taak meer te zien? Log in met een ander account: zie je niets van
   het vorige?
10. Laat een widget een dag op het scherm staan zonder de app te openen: staat "Vandaag" na middernacht goed?
11. Zet TalkBack aan: wordt "Voltooien: <taak>" voorgelezen bij de cirkel?

## Het kleine venster Taak toevoegen

De "+" van elke widget, de knop-widget "Taak toevoegen" en de tegel in de snelle instellingen openen een klein venster onderaan het
scherm, boven wat er al staat, zoals de widget van Todoist (`quickadd/QuickAddActivity`). De volledige app (de WebView) gaat niet open.

### Wat is gekozen, en waarom

| Onderdeel | Keuze | Reden |
|---|---|---|
| Venster | Een eigen `ComponentActivity` met een doorzichtig thema (`Theme.Tickory.QuickAdd`: `windowIsTranslucent`, gedimde achtergrond, schuift in 120 ms omhoog en in 90 ms weg: `Animation.Tickory.Sheet`), de inhoud een vlak onderaan met afgeronde hoeken; zonder Material Components | Geen WebView: het venster is er meteen, ook als de app niet draait, en werkt zonder verbinding. De gewone Android-onderdelen (`EditText`, `ToggleButton`, `Switch`, `PopupMenu`, `AlertDialog`) zijn genoeg, zonder extra bibliotheek |
| Taak en recente apps | `taskAffinity=""`, `excludeFromRecents`, `exported="false"` | Een eigen taak: het venster komt boven het startscherm en haalt de app niet naar voren; alleen de eigen widgets en de tegel kunnen het openen, met expliciete, onveranderlijke intenties |
| Herkennen | De server (`POST /api/v1/quick-add`, SPEC.md 5i) met `parseQuickAdd` en `addTask` van de web-app | Eén herkenner (`client/core/quickadd.js` en `dateNl.js`), geen Kotlin-kopie die uit de pas loopt. Het venster stuurt alleen tekst, het gekozen project, Vandaag/Morgen en de prioriteit |
| Zonder verbinding | Altijd eerst in een wachtrij op het toestel (`files/quickadd/queue.json`, atomair geschreven), dan versturen met de gewone verversing (`SyncWorker` → `sync/QuickAddSync`) | Eén weg, met en zonder verbinding; een herstart of een afgebroken verzoek laat niets vallen; het uuid blijft bij opnieuw proberen gelijk, dus de server maakt de taak één keer |
| "Morgen" | Het moment van intypen (`typed_at`, met de UTC-afwijking) en de tijdzone van het toestel gaan mee | Wat vrijdagavond laat offline is ingetypt en zondag aankomt, staat op zaterdag |
| Terug of ernaast tikken | Sluit zonder toe te voegen; staat er tekst, dan blijft die als **concept** tot de volgende keer, en het venster zegt dat ("Niet toegevoegd: je tekst staat er de volgende keer nog") | Niets kwijt zonder dat je het merkt, en geen extra vraag ("Weggooien?") in een venster dat juist snel moet zijn. Ook de thuisknop of een scherm dat uitgaat bewaart het concept |
| Een lijst plakken | Komt er tekst met regeleinden in het veld (plakken, of het klembord van het toetsenbord), of druk je op Toevoegen met meer regels, dan vraagt het venster "3 taken toevoegen?". Ja: elke regel een eigen taak in de wachtrij (`QuickAddQueue.splitPastedLines`, dezelfde regels als `splitPastedLines` in de web-app; allemaal of geen met `enqueueAll`). "Als één taak": de regels achter elkaar | Zoals de web-app; nooit maar een deel van een lijst in de wachtrij |
| Project | Uit de gegevens van de widgets: de Inbox en de projecten waar je niet alleen lezer bent, als boom. Eerst dat van de widget (de widget "Project of lijst"), anders het laatst gekozen, anders de Inbox | Zoals Todoist; een lezer kan er toch niets in zetten |

### Hoe het werkt

1. **Openen.** Zonder aanmelding (of met een verlopen sessie, of een http-adres buiten het eigen netwerk) opent het venster meteen de app,
   op `#add`, en sluit. Anders: het veld krijgt de focus en het toetsenbord komt omhoog (`stateAlwaysVisible`, en nog eens via
   `WindowInsetsController` als het venster de focus heeft). Het vlak schuift mee met het toetsenbord en de navigatiebalk (insets; ook
   op Android 15 en nieuwer, waar de app altijd van rand tot rand tekent), en is op een breed scherm hooguit 560 dp breed.
2. **Typen.** Toevoegen kan pas met tekst. Met verbinding vraagt het venster 450 ms na de laatste toets de **voorvertoning**
   (`dry_run`; er wordt niets aangemaakt) en toont die als labels onder het veld: titel, datum (`DueText`, of de herhaling), deadline,
   een ander project of sectie dan gekozen, labels (een nieuw label met "(nieuw)"), prioriteit en herinneringen. Een oud antwoord
   (je typte intussen verder) telt niet. Zonder verbinding, of als het niet lukt: geen voorvertoning.
3. **Toevoegen** (de knop of Enter, ook van een los toetsenbord). De taak gaat in de wachtrij met `{uuid, tekst, project (null = Inbox),
   due (today/tomorrow), prioriteit, typed_at, tz, account, vingerafdruk van de aanmelding}`; `SyncScheduler.refreshNow` start de
   verversing. Het venster zegt "Toegevoegd", of zonder netwerk "Toegevoegd, wordt verstuurd zodra er verbinding is", in het venster
   zelf, en blijft open voor de volgende taak, zoals bij Todoist: het veld wordt leeg (toetsenbord blijft omhoog), project en dag blijven,
   de prioriteit begint opnieuw. Terug of ernaast tikken sluit het.
4. **Versturen** (`QuickAddSync.flush`, na de afvink-wachtrij van de widgets). Per taak één verzoek, hooguit 25 per verversing:
   - gelukt (ook "met dit uuid al gelukt"): weg uit de wachtrij, en daarna ververst de verversing de widgets;
   - geweigerd (`FORBIDDEN`, `NOT_FOUND`, `LIMIT_REACHED`, `INVALID_ARG`, …) of een **oudere server** (404 zonder `quick_add`): weg, met een
     **melding** in het kanaal "Taken toevoegen" met de tekst en de reden; een tik opent de app met de tekst in Taak toevoegen, in het
     gekozen project en op de gekozen dag;
   - `401`: blijft staan, de sessie is verlopen (zoals bij het afvinken);
   - geen verbinding, `5xx`, `408` of `429`: blijft staan, opnieuw met hetzelfde uuid (oplopende pauzes, daarna het kwartierwerk);
   - na **veertien dagen** zonder verbinding: weg, met een melding.
   - Mag de app geen meldingen tonen (geen toestemming, meldingen of het kanaal uit), dan komt de tekst met de reden terug in het venster,
     de volgende keer dat je het opent (`QuickAddStore.keepReturned`, per account, hooguit twintig); na afmelden of bij een ander account niet.
5. **Wie.** Een taak heeft het account van de gecontroleerde widgetgegevens bij het intypen. Hij gaat alleen mee als dat account nu
   is aangemeld; was het account bij het intypen nog niet bekend (net ingelogd, eerste gegevens nog niet binnen), dan alleen onder
   dezelfde aanmelding. Zolang na een nieuwe aanmelding niet vaststaat van wie de gegevens zijn, wordt niets verstuurd. Een taak van
   een ander account (of een vorige aanmelding) gaat weg, met een melding; **afmelden** leegt de wachtrij, het concept en het laatst
   gekozen project, met een melding per taak die nog niet verstuurd was.
6. **Openen in de app.** Opent `MainActivity` met de tekst (met de gekozen prioriteit als "p2" erachter, tenzij je er al een typte),
   het project en de dag als extra's; de app maakt er `#share=` van (`ShareLink.draftFragment`, gekeurd door `DeepLink.isSafe`) en de
   web-app opent Taak toevoegen in dat project op die dag. Zonder tekst: `#add` zoals vroeger.

**Veiligheid.** Het venster is niet exporteerbaar; de intenties van de widgets en de tegel zijn expliciet en `FLAG_IMMUTABLE`, de
melding ook. Het token komt alleen uit de Keystore (`TokenVault`) en gaat alleen in de header naar de eigen server; een
`http://`-adres buiten het eigen netwerk opent het venster niet (dan de app, met zijn foutscherm). In de wachtrij staat de tekst
onversleuteld in de privé-opslag (zoals de gegevens van de widgets) en de **vingerafdruk** van de aanmelding (16 tekens van een
SHA-256, niet het token). `MainActivity` neemt de tekst-extra's ook van een andere app aan (hij is exporteerbaar, zoals voor Delen
naar Tickory): dat opent alleen het venster Taak toevoegen met tekst, en er wordt niets aangemaakt zonder bevestiging.

**Tests** (`core/QuickAddTest`, `sync/QuickAddSyncTest`, `quickadd/QuickAddActivityTest`, op een nagebootst Android): het venster opent
met de focus in het veld, het project komt uit de widget of de vorige keer, Vandaag/Morgen/prioriteit, toevoegen met en zonder
verbinding (en daarna versturen), Enter (het venster blijft open voor de volgende), het concept bij terug, ernaast tikken en de thuisknop, Openen in de app (en
wat `MainActivity` ervan maakt), de voorvertoning (pas na het typen, alleen met verbinding), elke weigering als melding, een oudere
server, `401`, tijdelijke fouten, de wachtrij na een herstart en per account, afmelden, veertien dagen, het manifest, 48 dp en de
teksten. Een mutatietest (`.mut/mutate_kt.py`, niet in de repo) controleert dat de tests de regels van de wachtrij echt bewaken.

### Alleen op een toestel te zien

Niets hiervan is op een telefoon of emulator geprobeerd. Alleen daar te controleren:

- hoe het venster eruitziet (vlak, hoeken, knoppen, de voorvertoning) in licht en donker, en op een tablet of liggend;
- of het toetsenbord echt meteen omhoog komt, per toetsenbord-app (Gboard, SwiftKey, Samsung) en per Android-versie, en of het vlak er
  netjes boven blijft (ook met gebaren- en knoppennavigatie);
- de animatie en het dimmen van wat erachter ligt, per launcher; of het venster boven het startscherm verschijnt en niet de app naar voren haalt;
- de tegel vanaf het vergrendelscherm (eerst ontgrendelen, dan het venster);
- TalkBack: wat er bij de knoppen, de schakelaar en de voorvertoning wordt voorgelezen;
- hoe snel een taak met verbinding in de widget staat, en of een taak die offline is toegevoegd na een nacht aankomt.

### Korte testlijst voor op een toestel

1. Tik op "+" in de widget Vandaag: komt het venster onderaan, met het toetsenbord omhoog, de knop Vandaag aan en de app niet geopend?
2. Typ "Tandarts bellen morgen om 9 uur #Werk p1": verschijnen er na een halve seconde labels (morgen 09:00, #Werk, P1)? Tik Toevoegen:
   "Toegevoegd" in het venster, het veld leeg en klaar voor de volgende, en binnen enkele seconden staat de taak in de widget en in de app?
3. Voeg er nog twee toe met Enter: blijft het venster open, met hetzelfde project? Tik ernaast: gaat het dicht?
4. Vliegtuigmodus aan: voeg een taak toe ("…wordt verstuurd zodra er verbinding is"), herstart de telefoon, zet de modus uit: komt
   de taak aan, met de goede datum?
5. Typ iets en tik ernaast: zegt het venster dat je tekst blijft, en staat die er bij de volgende keer nog?
6. "Openen in de app": opent de app Taak toevoegen met je tekst, in het gekozen project en op de gekozen dag?
7. Kies een project waar je lezer bent geworden (op een ander apparaat net zo ingesteld) of zet de server een versie terug: komt er een
   melding "Niet toegevoegd: …" met je tekst, en opent een tik de app met de tekst?
8. Plaats de tegel en tik erop vanaf het vergrendelscherm: eerst ontgrendelen, dan het venster?
9. Draai de telefoon, wissel donker/licht, gebruik een tablet: blijft alles leesbaar en bereikbaar?
10. TalkBack aan: worden het veld, de knoppen (met hun keuze) en de voorvertoning voorgelezen?

## Bekende beperkingen

- **Zonder verbinding openen werkt alleen met https.** De web-app bewaart zichzelf met een service worker, en browsers
  staan die alleen toe op https. Met een `http://`-adres opent de app buitenshuis dus niet; de herinneringen gaan wel af.
- **Eigen certificaten.** De app vertrouwt alleen certificaten die Android zelf vertrouwt (zoals Let's Encrypt), geen
  zelfgemaakte of zelf toegevoegde.
- **Een inlogpagina vóór de server** (Authelia, Cloudflare Access en dergelijke) werkt niet: de app opent alleen het
  ingestelde adres en kan `/health` en `/api/` dan niet bereiken. Inloggen via SSO in Tickory zelf (zie "Inloggen met SSO")
  werkt wel: dan staat de server open en doet Tickory het inloggen bij de provider.
- **Herinneringen van meer dan een uur geleden** (toestel stond uit) worden niet alsnog getoond.
- **Meldingen bij samenwerken komen tot een kwartier later**: zonder pushdienst haalt de app ze op bij het verversen.
- **Het kleine venster** herkent datums alleen in het Nederlands (zoals de web-app) en heeft geen eigen knoppen voor sectie, labels,
  herinnering of een andere dag dan vandaag of morgen: typ ze, of gebruik "Openen in de app". Mag de app geen meldingen tonen, dan komt
  een taak die de server weigert niet als melding terug, maar de volgende keer in het venster zelf (met de reden); na afmelden of bij
  een ander account niet, want dan hoort er niets van het vorige account op het toestel te blijven.
- De app plant hooguit 200 herinneringen, tot 30 dagen vooruit; bij elke verversing schuift dat venster mee.
