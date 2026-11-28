import type { furgonetkaEn } from './furgonetka.en.js';

export const furgonetkaPl: typeof furgonetkaEn = {
  name: 'Furgonetka', pdf: 'PDF A6', zpl: 'ZPL',
  description: 'Połącz osobno konto produkcyjne i testowe. Potem wybierzesz usługi przewoźników w opcjach dostawy.',
  redirectUri: 'Adres przekierowania OAuth dla obu aplikacji', copyUri: 'Skopiuj adres przekierowania', connection: 'Połączenie',
  production: 'Produkcja (zamówienia rzeczywiste)', sandbox: 'Sandbox (zamówienia testowe)',
  not_configured: 'Wpisz identyfikator i sekret klienta OAuth dla tego połączenia.',
  disconnected: 'Brak połączenia. Połącz konto firmowe Furgonetki.',
  connected: 'Połączono z Furgonetką.', reconnect_required: 'Połącz ponownie konto firmowe Furgonetki.',
  clientId: 'Identyfikator klienta OAuth', clientSecret: 'Sekret klienta OAuth', saveApp: 'Zapisz dane aplikacji',
  connect: 'Połącz z Furgonetką', disconnect: 'Rozłącz', replaceCompany: 'Zezwól na zmianę powiązanej firmy',
  openCanonical: 'Otwórz ustawienia pod zweryfikowanym adresem sklepu',
  connectFailed: 'Nie zapisano połączenia. Sprawdź konto i dane aplikacji, a potem spróbuj ponownie.',
  connectDenied: 'Odmówiono autoryzacji. Dotychczasowe połączenie pozostało bez zmian.',
  mapHeading: 'Klucz mapy w kasie', configured: 'Klucz mapy jest zapisany dla tego adresu.',
  recovery_required: 'Znajdź klienta mapy w Furgonetce i wklej tutaj jego klucz.',
  createMap: 'Utwórz klucz mapy', mapKey: 'Klucz mapy dla zweryfikowanego adresu kasy', saveMap: 'Zapisz klucz mapy',
  defaultsHeading: 'Dane nadawcy i domyślne parametry paczki', sendingPoints: 'Punkty nadania według przewoźnika',
  sendingPointsHint: 'Po jednym w wierszu: przewoźnik=kod punktu, any_apm lub any_parcel_shop. Pusty kod oznacza brak punktu.',
  lengthCm: 'Długość (cm)', widthCm: 'Szerokość (cm)', heightCm: 'Wysokość (cm)', weightKg: 'Waga (kg)',
  contents: 'Zawartość paczki', labelMode: 'Etykieta', printed: 'Etykieta drukowana', digital: 'Etykieta cyfrowa', printFormat: 'Format wydruku', saveDefaults: 'Zapisz ustawienia domyślne',
};
