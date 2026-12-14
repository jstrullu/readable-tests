# Readable Tests

[![Marketplace](https://vsmarketplacebadges.dev/version/jstrullu.readable-tests.svg?label=Marketplace&color=blue)](https://marketplace.visualstudio.com/items?itemName=jstrullu.readable-tests)
[![Installs](https://vsmarketplacebadges.dev/installs/jstrullu.readable-tests.svg)](https://marketplace.visualstudio.com/items?itemName=jstrullu.readable-tests)
[![Open VSX](https://img.shields.io/open-vsx/v/jstrullu/readable-tests?label=Open%20VSX)](https://open-vsx.org/extension/jstrullu/readable-tests)
[![CI](https://github.com/jstrullu/readable-tests/actions/workflows/ci.yml/badge.svg)](https://github.com/jstrullu/readable-tests/actions/workflows/ci.yml)

**Des résultats de tests lisibles dans VS Code, pour .NET et JavaScript** — TUnit / Microsoft.Testing.Platform, xUnit, NUnit, MSTest, **Vitest, Jest et Angular CLI**.

L'explorateur de tests vous dit *qu'un* test a échoué. Readable Tests vous montre *pourquoi*, d'un coup d'œil : ce qui était attendu, ce qui est sorti, où, et par quels appels — avec la même vue quelle que soit la stack.

L'interface suit la langue de VS Code (anglais ou français).

![Détail des échecs .NET](images/details-failures.png)

![Détail des échecs JavaScript](images/details-js-failures.png)

## Fonctionnalités

### Des échecs lisibles

- **Carte d'assertion** : l'assertion (`Assert.That(total).IsEqualTo(80)`, `expect(received).toBe(expected)`), puis **Attendu / Obtenu** avec les différences surlignées — diff caractère pour les chaînes (avec marqueur de caractère *manquant*), ligne à ligne pour les objets et le multi-lignes, valeur entière pour les nombres.
- **`Assert.Multiple`** : une carte numérotée par assertion en échec.
- **Causée par** : la chaîne des exceptions internes / `Error.cause`.
- **Extrait de code** autour de la ligne en échec, surligné et cliquable.
- **Pile d'appels nettoyée** : votre code d'abord, frames framework et `node_modules` repliées.
- **Fichiers qui ne chargent pas** (import manquant, erreur de compilation) : affichés comme un échec au lieu de disparaître.
- **Dans l'éditeur** : `✖ attendu 80 · obtenu 100` en fin de ligne de l'assertion, message complet au survol.
- Bouton **Copier** : nom du test, message et stack trace.

### Un arbre de tests efficace

- .NET : **Projet › Classe › Méthode › Cas**. JavaScript : **Projet › describe (fichier) › test**.
- Statut, **temps réellement écoulé** (tient compte du parallélisme), résumé d'une ligne sur les tests en échec.
- Lancer tout, un projet, une classe / un `describe`, un test, ou **seulement les échecs**.
- **Déboguer** un test, une classe / un `describe` ou un projet avec le bouton de débogage : points d'arrêt actifs, résultats dans l'arbre à la fin de la session. JavaScript : débogueur Node de VS Code. .NET : [extension C#](https://marketplace.visualstudio.com/items?itemName=ms-dotnettools.csharp) requise (applications MTP et xUnit v3 lancées sous le débogueur, testhost VSTest attaché).
- **Lancer avec couverture** (bouton couverture de la vue Tests, ou clic droit sur un projet / une classe / un test) : la couverture s'affiche avec l'affichage natif de VS Code — pourcentages dans l'explorateur, lignes couvertes ou non dans l'éditeur, vue Test Coverage. .NET : Microsoft.Testing.Platform avec `--coverage` (Microsoft.Testing.Extensions.CodeCoverage, inclus dans TUnit ; un `coverage.settings.xml`, `coverage.runsettings` ou unique `*.runsettings` à côté du `.csproj` ou dans un dossier parent, jusqu'à la racine du dépôt, est transmis automatiquement), VSTest avec le collecteur Microsoft Code Coverage intégré. JavaScript : Vitest (avec `@vitest/coverage-v8` ou `@vitest/coverage-istanbul` dans le projet) et Jest. Non disponible pour xUnit v3 natif et l'Angular CLI.

### Une exécution rapide

- **.NET** : un seul build, seulement si nécessaire (cause indiquée), lancement direct des applications de test MTP, variables de `launchSettings.json` appliquées.
- **JavaScript** : Vitest / Jest / Angular CLI du projet lancés avec `node`, uniquement sur les fichiers et tests sélectionnés.
- **Projets en parallèle**.
- **Progression en direct**, comme l'explorateur de tests de Visual Studio : les projets Microsoft.Testing.Platform (TUnit, runners MSTest / NUnit / xUnit v3) sont listés dès que leur binaire de test existe, avant toute exécution, et chaque test passe au vert ou au rouge dès qu'il se termine (mode serveur MTP, le protocole de Visual Studio). Les résultats JavaScript s'affichent fichier par fichier. Les projets VSTest affichent un compteur en direct ; leurs résultats complets arrivent à la fin du projet.
- **Mode watch** (bouton œil de la vue Tests, désactivé par défaut) : enregistrer un fichier relance uniquement les projets de test concernés — le projet JavaScript qui contient le fichier, ou les projets de test .NET qui sont ou référencent le projet du fichier (tous pour un fichier hors projet, comme `Directory.Build.props`). Les enregistrements rapprochés sont regroupés (1 s) et un enregistrement pendant une exécution déclenche une seule relance à la fin.

## Prérequis

- **.NET** : SDK 8+ ; pour les projets Microsoft.Testing.Platform, l'extension de rapport TRX (incluse dans le méta-paquet `TUnit`).
- **JavaScript** : Node.js dans le `PATH` et dépendances installées (`npm install`).

## Paramètres et limites

Voir le [README anglais](README.md#settings) : mêmes paramètres, descriptions traduites dans VS Code.

Principales limites : découverte avant la première exécution pour les projets MTP déjà compilés uniquement, débogage .NET avec l'extension C# uniquement, Angular uniquement avec le builder `@angular/build:unit-test` (Vitest, pas Karma), Yarn PnP non pris en charge, mode watch déclenché uniquement par les enregistrements dans VS Code, workspace approuvé requis.

## Confidentialité

Aucune télémétrie.

## Licence

[MIT](LICENSE)
