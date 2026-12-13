# Audit — modifier un repas / ingrédient du journal (07/12/2026)

Sources : code (`app.js`) et constat live (Claude in Chrome, PC) sur « Emmental (45g) » (06/12, ingrédient de recette) et « Déjeuner composé (412g) » (05/12, entrée IA). Rien enregistré ; base relue inchangée après.
Objectif : moins de boutons, moins chargé, modifier une quantité en un seul écran.

## 1. Constat live

- **Deux familles d'entrées** : celles de l'IA ont toutes une note `||… →` (même pour 1 aliment), donc un tableau éditable dans le popup ; les ingrédients de recette (📚) et les ajouts manuels n'en ont pas, donc popup sans aucun champ.
- **Popup détail** : 7 boutons pleine largeur, 6 couleurs (Modifier, Via IA, Favoris, Déplacer, Copier, Supprimer, Fermer), jusqu'à 9 avec « Sauvegarder dans ma base » et « Enregistrer les modifications ». Deux boutons « primaires » de même poids.
- **Tableau IA** : qté 412 → 300 : kcal et total figés pendant la saisie, aucun bouton. Après avoir quitté le champ : 873 kcal et « Enregistrer les modifications » apparaît **en 3e position**. L'en-tête reste « (412g) · +1 199 kcal ».
- **Formulaire « Modifier »** : date affichée vide (jj/mm/aaaa), aucun champ focalisé, grand vide, **3 façons de fermer** (×, Annuler la modification, Fermer).
- **Modifier une entrée IA** : le formulaire ne reçoit que nom/qté/kcal-100 ; enregistrer réécrit `desc = nom (qté)` → **la note d'ingrédients est perdue** (l. 2939 et 3163).

## 2. Inventaire des actions sur une entrée (doublons)

| Action | Où aujourd'hui | Doublon |
|---|---|---|
| Changer la quantité | Popup (entrées IA seulement) **et** formulaire Modifier | oui, avec 2 comportements différents |
| Autres champs (nom, kcal/100, macros, date) | Formulaire Modifier | — |
| Corriger via IA | Popup « Via IA » | — |
| Favori / Sauvegarder dans ma base | Popup (l'un ou l'autre selon le cas) | — |
| Déplacer | Popup → 2e popup (catégorie + date) | quasi identique à Copier |
| Copier vers un autre jour | Popup → 2e popup (catégorie + date) **et** balayage | oui (×2) |
| Supprimer | Popup **et** balayage | oui |
| Fermer | Bouton Fermer, tap dehors, glisser vers le bas | 3 moyens |

## 3. Cible proposée

### Popup détail = écran d'édition (aliment simple ou IA à 1 ligne)

```
 ───────────────────────────────
  Emmental                [☆] [⋯]
  171 kcal · P 12,8 · G 0,2 · L 13,1     ← recalculés à chaque chiffre
  ┌──────────────────────────────┐
  │  [−]       45 g        [+]   │       ← champ direct, ±5 g
  └──────────────────────────────┘
  [         Enregistrer          ]      ← toujours là, grisé si inchangé
 ───────────────────────────────
```
- Menu **⋯** : Plus de champs… · Corriger via IA · Déplacer ou copier · Ajouter à ma base · Supprimer (rouge).
- **☆** : favori (icône seule, remplace le bouton pleine largeur).
- Fermer : tap dehors / glisser vers le bas (bouton « Fermer » retiré).
- **Avant : 7 à 9 boutons → après : 1 bouton + 2 icônes.** Modifier des grammes : 4 actions sur 2 écrans → 3 actions sur 1 écran (tap entrée, taper la qté, Enregistrer).

### Entrée IA à plusieurs ingrédients
Une ligne par ingrédient : `Nom ……… [ 120 g ]  209 kcal  ✕`. Kcal/100 masqué (accessible via « Plus de champs »). Total recalculé à chaque chiffre, même bouton Enregistrer collé en bas. L'en-tête (qté et kcal) est mis à jour à l'enregistrement.

### Formulaire « Plus de champs » (ex-Modifier)
Date pré-remplie avec celle de l'entrée, focus sur la quantité, vide supprimé, un seul moyen de fermer (× en haut) ; « Annuler la modification » et « Fermer » retirés. Conserve la note d'ingrédients.

### Déplacer ou copier
Les deux popups fusionnés : catégorie + date, deux boutons côte à côte **[Déplacer] [Copier]**. Copier rapide reste disponible par balayage.

## 4. Bugs à corriger au passage

1. Perte de la note d'ingrédients en passant par « Modifier » (grave).
2. En-tête du popup et titre non mis à jour après « Enregistrer les modifications » (qté du titre, colonne `qty`).
3. `_confirmCopyEntry` ne recopie pas `qty` ni `kcal_100` (la copie perd la quantité stockée).
4. `val` (1199) ≠ TOTAL de la note (1200) sur l'entrée IA du 05/12 : arrondi à aligner.
5. Commentaire obsolète « Swipe supprimé » (l. 4600) alors que le balayage existe.

## 5. Lots proposés (chacun vérifié en live)

| Lot | Contenu | Risque |
|---|---|---|
| L1 | Bugs 1, 3 (perte de note, copie incomplète) | faible, correctif |
| L2 | Nouveau popup : qté directe ± , recalcul live, Enregistrer fixe, ☆ + ⋯ ; tableau IA allégé ; bug 2 | moyen (cœur du parcours) |
| L3 | Formulaire « Plus de champs » nettoyé (date, focus, 1 seul fermer) | faible |
| L4 | Fusion Déplacer / Copier | faible |

**Décision (07/12/2026) : on corrige tout, L1 → L4, dans cet ordre.** Points non tranchés explicitement : on retient les recommandations par défaut (±10 g ; « Corriger via IA » dans ⋯ ; bouton Enregistrer explicite, pas d'enregistrement auto à la fermeture).

## 6. Suivi

| Lot | État |
|---|---|
| Audit (code + live) | fait, vérifié le 07/12 |
| L1 | fait, vérifié live le 07/12 (commit 5866892) — inclut aussi les bugs 4 et 5 |
| L2 | fait, vérifié live le 07/12 (commit db0856a) — bug 2 inclus |
| L3 | fait, vérifié live le 07/12 (commit 5f3adc3) |
| L4 | fait, vérifié live le 07/12 (commit 77dd64b) |

Pour chaque lot : modifier `app.js` (+ `styles.css`) **et** reporter dans `index-complet.html`, `node verify.js`, commit + push, vérification live (hard reload) sur une **entrée de test** créée pour l'occasion puis supprimée, jamais sur les vrais repas.

Revue de session (07/12) : la vérification live a d'abord échoué (contrôle de sécurité de Claude in Chrome sans réponse) puis a fonctionné au tour suivant. Le constat live a révélé ce que le code seul ne montrait pas : les entrées IA ont toutes un tableau éditable, d'où l'écart de comportement remarqué par l'utilisateur.

Revue de session (07/12, correction L1 → L4) : les 4 lots sont codés, poussés et vérifiés en live (PC, Claude in Chrome, hard reload après désenregistrement du SW) sur des entrées de test « ZZ TEST … » créées puis supprimées (0 restante, aucune erreur console). Vérifié : note conservée et mise à l'échelle par « Plus de champs » (TOTAL = val), copie avec `qty`/`kcal_100`, recalcul à chaque chiffre (qté simple et plat IA), en-tête/`qty` du plat mis à jour, date pré-remplie + focus qté + feuille sans vide, popup Déplacer/Copier unique (aussi via balayage). Bugs 4 (arrondi IA : `_alignAINote`) et 5 (commentaire) corrigés au passage.
Pièges : `sed -i` sous Git Bash convertit CRLF → LF (à éviter sur ces fichiers, passer par Node) ; Pages met ~1 min à déployer, tester avant donne l'ancien code.
Non testé : rendu sur téléphone (Pixel 8 / PWA Brave) — à regarder au prochain usage réel ; les boissons en portions et le sport gardent un bouton « Modifier » (pas de qté directe, libellés composés).

Revue de session (07/12, vérification mobile) : vérifié sur le Pixel 8 (ADB + CDP, Brave) avec des entrées « ZZ TEST » supprimées ensuite (0 restante) — qté au clavier (pavé numérique, recalcul live, popup au-dessus du clavier), −/+ (le + marche du 1er tap même clavier ouvert), Enregistrer (base OK), plat IA à 2 ingrédients (total, en-tête, macros et note en base suivent), menu ⋯ → Déplacer / Copier (base OK) et Plus de champs (date, focus qté, kcal/100 recalculé).
Ajout (demande utilisateur) : dans Déplacer ou copier, le moment de la journée est en 5 boutons visibles (« Moment ») au lieu d'une liste « Catégorie » — commit 0938fe6, vérifié live sur le téléphone (tap Dîner → Déplacer → catégorie Dîner en base).
Découvertes non traitées : (1) vide ~70 px au-dessus du titre de « Plus de champs » (Modifier entrée) sur mobile ; (2) après édition d'un plat IA, `kcal_100` n'est pas mis à jour en base (144 au lieu de 142) — sans effet visible aujourd'hui ; (3) le 1er `location.reload()` après déploiement a encore servi l'ancien app.js malgré le SW network-first (`cache:'reload'`), le 2e était à jour — à creuser si ça se reproduit chez l'utilisateur.
Pièges : l'intent PWA ouvre ici un onglet Brave avec barre d'adresse → décalage de calibration y ≈ 279 (pas 131) ; l'intent ne recharge pas forcément une page déjà ouverte ; ne lister que l'onglet LeGrosBarbu dans `:9222/json` (les URL des autres onglets peuvent contenir des jetons).

## 7. Correction rapide dose + kcal (13/12/2026) — commits 1be3b7d, c084085

Demande : « corriger facilement la dose, les calories » pour repas, ingrédients et sport ; + « taper sur Vélo ouvre le clavier sur les kcal ».
- Popup d'entrée : champ kcal éditable (aliment, plat IA, sport) — la dose reste, kcal/100 et macros suivent ; sport : durée −/+ 5 min (distance et libellé réécrits ; en mode « kcal machine » les kcal ne dépendent pas de la durée) ; boisson en portions : −/+ portions ; bouton « Modifier » retiré (formulaire complet dans ⋯ → Plus de champs). `kcal_100` désormais mis à jour à chaque enregistrement (découverte 2 du 07/12 corrigée).
- Éditeur de recette : dose et kcal de chaque ingrédient éditables sur la ligne (✎ = tous les champs, ✕ = supprimer).
- Vélo : le bouton « Vélo » met le focus sur « Kcal affichées sur le vélo ».
- Vérifié : logique isolée (Node) ; PC (Claude in Chrome, Brave, entrées « ZZ TEST » supprimées, 0 restante) : aliment 171→200 (P 12,8→15, kcal_100 444,4), sport 30→35 min (2,5→2,9 km, 175 kcal), boisson 2→3 pintes (300 kcal, 150 cl), plat IA 460→500 (141+359) ; recette 150 g / 400 kcal. Pixel 8 (ADB, PWA par l'icône Santé, après « Actualiser ») : vrai tap sur Vélo → clavier numérique ouvert (mInputShown false→true), focus sur in-bike-machine-kcal, valeur tapée visible.
- Non vérifié sur téléphone : popup d'entrée et éditeur de recette (testés sur PC seulement). Bémol : le bas du champ kcal vélo est légèrement rogné par le clavier (le chiffre reste lisible).
- Piège : la PWA ouverte garde l'ancien code tant qu'on n'a pas tapé « Actualiser » (bannière apparue ~6 s après `registration.update()`).
- Hors sujet traité à la demande : suppression du trajet favori « Aller-Retour Bureau » et du lieu « Bureau » (réglages serveur relus). La PWA du téléphone, si elle était restée ouverte, peut republier ses anciens réglages : à recontrôler.

### 7bis. Vérification téléphone + correctifs (13/12/2026) — commits 1051d1d, 948e204

Pixel 8 (ADB, PWA par l'icône Santé, vrais taps + clavier), entrées « ZZ TEST » supprimées, 0 restante, aucune recette enregistrée :
- Vérifié en base depuis le tél : aliment 171→200 kcal ; sport 30→35 min / 2,9 km / 175 kcal ; plat IA 460→500 (141+359, kcal_100 166,7) ; éditeur de recette (150 g → 195 kcal).
- **Bug 1 trouvé au tél, corrigé** : kcal d'un ingrédient de recette tapés chiffre par chiffre (4, 40, 400) → mise à l'échelle relative à la valeur précédente, arrondis cumulés (lipides tombés à 0). Désormais base figée au focus (`_rbKcalFocus`). Revérifié au tél : 400 kcal → P 75,2 / L 8,7.
- **Bug 2 trouvé au tél, corrigé** : clavier ouvert → bouton « Enregistrer » du popup (plat IA) caché sous le clavier. `_detailFitViewport()` pose le bas du popup sur le haut du clavier (visualViewport). Revérifié au tél : bouton entièrement visible, tap direct clavier ouvert → 500 kcal en base.
- **« Format invalide » du mode IA** (signalé par l'utilisateur) : reproduit en live (1 repas sur 8, « sushi ») — Gemini renvoie un JSON coupé net (`{"type":"food","food":"Sushis, sash`, finishReason STOP). Correctifs : `responseMimeType: 'application/json'` + 1 réessai automatique si réponse inexploitable (askAI et photo, helper `_aiParseJson`). Après correctif : 11 repas sur 11 OK (dont 4 sushis ; 2 bascules sur le modèle de secours après un 503). Petit échantillon : à confirmer à l'usage.
- **Piège ADB** : un tap en haut à droite (bouton « Actualiser ») est tombé sur une **notification Instagram** qui s'affichait au même endroit et a ouvert une conversation privée (rien envoyé ; contenu non utilisé). Pour « Actualiser », déclencher le bouton par CDP (`click()` sur le bouton) plutôt que par tap écran ; vérifier le focus (`mCurrentFocus`) après chaque tap important. Autre piège : le 1er tap sur le dossier Santé après `KEYCODE_HOME` peut partir avant que l'écran soit prêt → relire par `uiautomator dump`.
- Reste : rendu du popup/éditeur recette sur petits écrans autres que le Pixel 8 non vu ; field kcal vélo légèrement rogné par le clavier (lisible).

### 7ter. Fin de session du 13/12/2026

- Dernier correctif poussé : **e5b273c** — champ « Kcal affichées sur le vélo » recentré (scrollIntoView ~550 ms après l'ouverture du clavier), cache SW bt-v12. `node verify.js` OK. **Non vérifié sur le téléphone** : à la fin, le Pixel 8 était verrouillé (écran de verrouillage ; le code n'est jamais saisi par Claude) — test à refaire : PWA par l'icône Santé, « Actualiser » par CDP (`click()`), taper « Vélo », vérifier que le champ est entièrement visible (`getBoundingClientRect` bas ≤ `visualViewport.offsetTop + height`).
- Backlog : (fait/vérifié) dose+kcal popup, sport, portions, recette, clavier vélo (focus), popup au-dessus du clavier, kcal recette chiffre par chiffre, « Format invalide » IA (11/11) ; (à vérifier) recentrage du champ vélo ; (à décider) rendu sur d'autres tailles d'écran ; (à surveiller) « Format invalide » à l'usage.
- Suppressions faites à la demande : trajet favori « Aller-Retour Bureau » et lieu « Bureau » (réglages serveur relus) — si la PWA du tél était restée ouverte, elle peut les republier : recontrôler.

**Mise à jour (13/12/2026, après déverrouillage)** : `e5b273c` **vérifié sur le Pixel 8** (PWA par l'icône Santé, « Actualiser » par CDP, vrais taps « + » → Sport → Vélo) : clavier numérique ouvert (mInputShown false→true), focus sur `in-bike-machine-kcal`, boîte du champ entièrement visible (198–275 dans la zone visible 0–474), modale fermée sans enregistrer, 0 entrée créée, veille remise à 60000. Backlog : le point « rogné par le clavier » est **clos**. Reste : « Format invalide » IA à surveiller ; rendu sur d'autres tailles d'écran non vu.
