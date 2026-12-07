# Audit — ajouter un aliment au journal (07/12/2026)

Sources : code (`app.js` : `openModal`, `searchFood`, `fillFood*`, `recalc`, `submitEntry` ; `index.html` : `#modal-add`, `#fab-menu`) et constat live (Claude in Chrome, PC) : + → Déjeuner → « emmental » → choix → quantité. **Rien enregistré.** Statistiques d'usage lues en base (lecture seule, 60 derniers jours).
Objectif : ajouter un aliment courant en moins de gestes, enchaîner plusieurs aliments d'un repas sans tout recommencer.

## 1. Chiffres d'usage (60 jours, entrées alimentaires)

- **966 entrées**, 164 repas → **5,9 aliments par repas** en moyenne ; 124 repas sur 164 ont ≥ 3 aliments.
- Dont 133 ingrédients de recette (📚) et 83 entrées IA → **~750 ajouts manuels** par ce parcours.
- **70 % des entrées (679/966) concernent un aliment déjà saisi** ; le top 10 revient 15 à 28 fois chacun.
- 195 aliments dans « Ma base », **3 favoris** seulement.

→ Le parcours est surtout utilisé pour **ré-ajouter des aliments connus, plusieurs à la suite**. Il n'est optimisé ni pour l'un ni pour l'autre.

## 2. Parcours actuel (aliment déjà connu)

| # | Geste | Remarque |
|---|---|---|
| 1 | Tap **+** | menu plein écran à 7 choix |
| 2 | Tap **Déjeuner** | |
| 3 | Tap le champ de recherche | pas de focus auto (volontaire : clavier mobile) ; **aucune suggestion** affichée tant qu'on n'a rien tapé |
| 4 | Taper le nom | recherche après 600 ms |
| 5 | Tap le résultat | |
| 6 | Tap la quantité | **pas de focus** après le choix |
| 7 | Effacer + taper la qté | pas de −/+ (contrairement au nouvel écran d'édition) |
| 8 | Tap **Valider** | la modale **se ferme** |

**8 gestes et 2 saisies clavier par aliment** ; pour un repas de 6 aliments, tout est **répété 6 fois** (y compris + et le choix du repas).

## 3. Constat live

- **Écran d'ouverture chargé et vide de sens** : avant tout choix, on voit déjà Quantité 100, Kcal/100 vide, Prot/Gluc/Lip à 0, « 0 kcal », Valider, Fermer. 4 boutons de raccourci (Recette, Aliments, Scanner, IA) de 4 couleurs.
- **Aucune suggestion au départ** : ni récents, ni fréquents, ni favoris (`showCustomFoodsSuggestions()` se contente de masquer la liste).
- **Résultats** : 11 pour « emmental », dont **2 doublons exacts** (« Emmental » et « Emmental râpé » apparaissent en *Perso* et en *Brut*, mêmes kcal) — la base locale a été importée dans « Ma base », mais la recherche affiche toujours les deux. Ordre : Perso, Brut, Ciqual, OFF — pas d'ordre d'usage. Liste limitée à 260 px, « + Créer » tout en bas après défilement.
- **Après le choix** : qté pré-remplie avec la dose habituelle (45 g — bien), kcal total recalculé. Mais : pas de focus sur la qté ; les macros affichées sont **pour 100 g** alors que le gros chiffre est le **total** (étiquettes « Prot. 28,5 » ambiguës) ; aucun rappel visuel de l'aliment choisi en dehors du texte du champ de recherche.
- **2 moyens de fermer** (× et bouton Fermer) + glisser.
- **« Aliments »** ouvre une 2e modale « Mes aliments » qui **refait la même chose** (son propre champ de recherche, + Créer, IA, Scanner) : deux portes pour un même besoin.

## 4. Bugs trouvés

1. **Bouton 📦 « Ajouter à ma base » des résultats Ciqual/OFF cassé** : `saveOPFToBase()` (app.js l. 1728) teste `existing` sans jamais le déclarer → `ReferenceError` au clic, rien ne se passe. Confirmé sur le code déployé (variable absente de la fonction et de `window`). Probable ligne de recherche du doublon supprimée par erreur.
2. **Ajout à 0 kcal silencieux** : taper un nom sans choisir de résultat puis Valider enregistre une entrée à 0 kcal (seule la qté est contrôlée dans `submitEntry`). *Constat code, non reproduit (pour ne rien écrire).*
3. **Doublons Perso/Brut** dans les résultats (voir §3) : la déduplication par nom n'est faite que pour Ciqual/OFF, pas entre « Ma base » et la base locale.
4. Noms Ciqual insérés sans `escHtml()` dans les résultats (l. ~1665) — risque faible (données Ciqual), mais incohérent avec le reste.

## 5. Cible proposée

```
 ───────────────────────────────
  + Déjeuner · auj. ▾              ×
  [ 🔍 Rechercher un aliment…   ] [📷] [🤖]
  RÉCENTS / FRÉQUENTS (Déjeuner)
  Emmental            45 g   171 kcal  [+]   ← 1 tap = ajouté avec la dose habituelle
  Pain complet        60 g   148 kcal  [+]
  …
 ───────────────────────────────
```
- **Écran 1 = choisir** : recherche + liste « récents/fréquents » (calculée depuis le journal, de préférence pour ce moment de la journée). Le formulaire qté/macros n'apparaît **qu'après** un choix. Le bouton **[+]** d'une ligne ajoute directement avec la dernière quantité utilisée (1 tap).
- **Écran 2 = quantité** (même modèle que le nouvel écran d'édition) : nom, kcal + macros **totaux** recalculés à chaque chiffre, `[−] 45 g [+]` avec focus sur la qté, un bouton **Ajouter**. Kcal/100 et macros/100 repliés dans « Détails ».
- **Ajout en série** : après Ajouter, on **revient à l'écran 1** (même repas, même date) avec un toast « Emmental ajouté · Annuler », au lieu de fermer. Fermer = × ou glisser.
- **Raccourcis** : Scanner et IA en icônes à côté de la recherche ; « Ajouter une recette » reste ; le bouton « Aliments » disparaît (ses favoris remontent dans la liste de l'écran 1).
- **Gain** : aliment fréquent 8 gestes → **3** (+, Déjeuner, [+]) ; repas de 6 aliments ≈ 48 gestes → **~8-15**.

## 6. Lots proposés (chacun vérifié en live sur des entrées « ZZ TEST » supprimées ensuite)

| Lot | Contenu | Risque |
|---|---|---|
| A1 | Bugs 1 à 4 (📦, 0 kcal bloqué avec message, doublons, `escHtml`) | faible, correctif |
| A2 | Liste **récents/fréquents** affichée à l'ouverture (avant toute frappe), avec ajout direct [+] à la dose habituelle | moyen |
| A3 | Écran quantité : focus qté, −/+, totaux kcal **et macros** en direct, Kcal/100 + macros/100 repliés, formulaire masqué tant que rien n'est choisi, bouton Fermer retiré | moyen (cœur du parcours) |
| A4 | Ajout en série : rester dans la modale après Ajouter + toast « Annuler » | faible |
| A5 | Simplifier les raccourcis (Scanner/IA en icônes, retrait du bouton « Aliments ») | faible, mais change une habitude |

Hors périmètre de cet audit : Boissons (portions), Sport, Assistant IA, création d'aliment (« + Créer »), scanner. Non testé : rendu mobile (Pixel 8 / PWA Brave), à faire lot par lot.

**Décision (07/12/2026) : « go comme tu veux » → recommandations retenues** : ordre A1 → A4 → A2 → A3, A5 optionnel ; [+] ajoute directement (filet : toast Annuler) ; fréquents par repas, repli tous repas hors boissons si < 4.

## 7. Suivi

| Lot | État |
|---|---|
| Audit (code + live PC + stats) | fait le 07/12 |
| A1 | fait, vérifié live PC le 07/12 (7c2ce28) |
| A4 | fait, vérifié live PC le 07/12 (a802f8e) — toast passé de 4 à 7 s (trop court au test) ; corrige aussi le toast « Ajouté » affiché après une modification |
| A2 | fait, vérifié live PC le 07/12 (0011d62 + e17becb) |
| A3 | fait, vérifié live PC le 07/12 (71afb11) — aliments seulement (Boissons/Sport inchangés) ; lien « Saisie manuelle » ajouté pour garder la saisie libre |
| A5 | optionnel, à décider après usage de A2 (le bouton « Aliments » fait peut-être doublon avec les fréquents) |

Revue de session (07/12, A1/A4/A2) : vérifié en live PC (SW désenregistré + hard reload) — plus de doublons Perso/Brut ; 📦 ajoute puis retire (base revenue à 195) ; nom sans choix → message, rien en base ; après Valider la modale reste sur le même repas, toast « ✓ X ajouté · Annuler » (Annuler par vrai clic → entrée supprimée) ; fréquents affichés à l'ouverture (Déjeuner : Ail, Oignons, Chou chinois, Sauce soja…), [+] → entrée en base puis annulée, tap ligne → qté et kcal identiques à la liste ; Boissons : 5 fréquents en tête, conservés au dépli de la liste. Entrées de test « ZZ TEST » et Ail : 0 restante. Aucune erreur console.
Pièges : (1) `app.js` contient 3 fins de ligne `\r\r\n` historiques (l. ~7483, graphique protéines) → git le traite en binaire ; l'outil Edit les normalise, d'où un diff de tout le fichier. Script de synchro (`sync_bundle.js`, scratchpad de session) qui les restaure et recopie styles.css/app.js dans index-complet.html — à recréer si besoin, ou supprimer ces `\r` en un commit dédié. (2) Les anciennes entrées n'ont pas `qty` rempli : relire la qté dans le libellé « (50g) ».
Non testé : téléphone (Pixel 8 / PWA Brave) — à faire avec A3. Découverte : le journal a aussi des boutons « + Ajouter à <repas> » par repas (autre porte d'entrée vers la même modale, non auditée).

Revue de session (07/12, A3) : vérifié live PC (SW désenregistré + hard reload) — ouverture Déjeuner : qté/Détails/pied masqués, 8 fréquents, lien Saisie manuelle ; clic Oignons → qté 50 sélectionnée avec focus, 20 kcal, totaux P/G/L justes, « Détails · 40 kcal / 100 g » replié ; 2 clics [+] → 70 g, 28 kcal ; ajout réel « ZZ TEST Oignons » → en base val 28, P 0,8 / G 6,5 / L 0,1, qty 70 (= affichage), retour à l'écran choisir + toast ; entrée supprimée (0 restante). Recherche vidée → retour liste sans kcal résiduelles ; Boissons et Sport : ancien formulaire intact ; modification (« Plus de champs ») : formulaire + Détails dépliés, focus qté. Aucune erreur console. Modifications faites par script Node (remplacements exacts) : les 3 fins de ligne CR-CR-LF d'app.js sont préservés, diff limité.
Découverte (non corrigée, antérieure à A3) : après une ouverture en Sport, `static-footer` reste posée sur la feuille si on modifie ensuite une entrée (pied non collant).
Vérification mobile (07/12, Pixel 8, PWA Brave, CDP + vrais taps ADB) : A3 — écran choisir conforme ; tap Oignons → focus qté + clavier numérique ouvert, 50 sélectionné ; saisie 70 → 28 kcal, P 0,8 / G 6,5 / L 0,1 ; touche Entrée → entrée créée identique à l'affichage, retour à l'écran choisir (A4) ; tap Annuler du toast → entrée supprimée (A4). A2 — tap [+] Ail → entrée créée, Annuler → supprimée. 0 entrée de test restante. Veille remise à 60000.
Constats mobile (non corrigés, à décider) : (1) clavier ouvert, il recouvre totaux P/G/L, Détails et le pied (kcal + Ajouter) : seul le stepper reste visible (la rangée de raccourcis occupe 2 lignes au-dessus) ; Entrée (→) ajoute bien. (2) [+] recopie la dernière entrée du même aliment : si elle est ancienne, `qty` reste null (Ail) — repli possible sur la qté du libellé.
Constats mobile traités (07/12, d81f1ff) : (1) raccourcis Recette/Aliments/Scanner/IA masqués une fois l'aliment choisi (2 lignes en moins au-dessus du stepper) ; (2) [+] fréquent : `qty` et `kcal_100` relus dans le libellé si l'entrée modèle est ancienne. Vérifié live PC : raccourcis visibles à l'écran choisir, masqués après choix ; [+] Ail → qty 15, kcal_100 133, val 20 (entrée supprimée, 0 restante). **Non vérifié sur le Pixel 8** : le téléphone était utilisé (Gmail au premier plan) puis débranché — reste à mesurer, clavier ouvert, ce qui reste visible (totaux, Détails, kcal, Ajouter).

Vérification Pixel 8 du correctif d81f1ff (07/12, 09:46, PWA Brave lancée par l'icône — mode standalone 411×840 ; CDP + vrai tap ADB, rien enregistré) : Déjeuner → tap « Oignons » → focus qté, clavier numérique ouvert, zone visible 474 px. Raccourcis masqués ✓ ; titre, recherche, stepper (221–292), totaux P/G/L (302–317) et « Détails » (327–354) **entièrement visibles** ✓ ; carte « 20 kcal pour 50 g » visible en partie (haut, ~364–474) ; **bouton Ajouter caché** (497–545, ~70 px sous le bord, accessible en faisant défiler la feuille ; la touche → du clavier ajoute toujours). Constat (1) résolu pour l'essentiel. Restes possibles, à décider : bande vide ~60 px au-dessus du titre, barre d'autoremplissage Brave (clé/carte/lieu) qui prend ~45 px — non maîtrisable côté app. Piège : l'intent `ACTION_START_WEBAPP` du CLAUDE.md a ouvert cette fois l'app dans un **onglet Brave** (barre d'URL, viewport 736 px) et non en plein écran : pour une mesure de hauteur, passer par la vraie icône et contrôler `matchMedia('(display-mode: standalone)')`.

Ajouter visible clavier ouvert (07/12, 09:49) : règles CSS limitées à `.add-food.kb-static-footer:not(.add-picking)` (poignée masquée, titre et pied resserrés, carte kcal sur une ligne). Testé sur Pixel 8 (PWA plein écran, CSS injecté par CDP avant déploiement, vrai tap « Oignons », rien enregistré) : clavier ouvert, 474 px visibles — titre 49–76, stepper 189–260, totaux 270–285, Détails 295–322, kcal 341–390, **Ajouter 398–445, entier** (avant : 497–545, caché). Clavier fermé : mise en page normale (carte kcal 106 px, poignée visible). `node verify.js` OK. Commité et poussé (de1438d) ; icônes supprimées par erreur dans le dossier de travail restaurées. **Vérifié en live sur Pixel 8 (09:55)** : PWA lancée par l'icône, rechargement normal via le SW (contrôleur actif, 6 règles chargées, aucune injection), vrai tap « Oignons » → mêmes mesures (Ajouter 398–445 / 474, entier). Rien en base, veille remise à 60000.
