export const expectedRefundPreviewPl = {
  action: 'Zwróć pieniądze',
  access: 'To, czy klient zachowa dostęp, zależy od ostatniej płatności za subskrypcję.',
  running: 'Stripe może nadal pobierać płatności subskrypcji, w tym za nieopłaconą fakturę.',
  unverified: 'Nie udało się sprawdzić subskrypcji. Może ona nadal działać.',
  hint: 'Aby zatrzymać odnowienia, anuluj subskrypcję w panelu Stripe. Sprawdź też nieopłacone faktury.',
  title: 'Po zwrocie całej kwoty Stripe może nadal pobierać płatności za subskrypcję',
  body: 'Stan magazynu i lista do spakowania zostają bez zmian. To, czy klient zachowa dostęp, zależy od ostatniej płatności za subskrypcję. Jeśli stan albo pakowanie trzeba zmienić, zrób to ręcznie.',
  status: 'Sprawdź status zamówienia po zwrocie.',
  unverifiedTitle: 'Po zwrocie całej kwoty sprawdź dostęp i status zamówienia',
  unverifiedAccess: 'Po zwrocie sprawdź dostęp.',
  unverifiedBody: 'Stan magazynu i lista do spakowania zostają bez zmian. Po zwrocie sprawdź dostęp. Jeśli stan albo pakowanie trzeba zmienić, zrób to ręcznie.',
} as const;
