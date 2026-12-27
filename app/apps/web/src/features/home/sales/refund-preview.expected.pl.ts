export const expectedRefundPreviewPl = {
  action: 'Zwróć pieniądze',
  access: 'Dostęp może się zakończyć lub pozostać, zależnie od ostatniej płatności subskrypcji.',
  running: 'Stripe może nadal pobierać płatności subskrypcji, w tym za nieopłaconą fakturę.',
  unverified: 'Nie udało się sprawdzić subskrypcji. Może ona nadal działać.',
  hint: 'Sprawdź subskrypcję i nieopłacone faktury w panelu Stripe.',
  title: 'Zwrot całej pozostałej kwoty: płatności subskrypcji mogą być kontynuowane',
  body: 'Stan magazynu i lista do spakowania zostają bez zmian. Dostęp może się zakończyć lub pozostać, zależnie od ostatniej płatności subskrypcji. Jeśli stan albo pakowanie trzeba zmienić, zrób to ręcznie.',
} as const;
