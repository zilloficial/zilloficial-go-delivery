import { MessageCircle, Phone, UserRound } from 'lucide-react';
import { Button, Card } from '@/components/ui';
import { phoneLinks } from '@/lib/phone';

/**
 * Bloco visível do cliente final: nome, telefone formatado e botões
 * grandes Ligar/WhatsApp. Sem telefone (ou número inválido) mostra só
 * o nome — e o número como veio, se houver — sem botão morto.
 */
export function CustomerContact({ name, phone, whatsappText, className }: {
  name: string;
  phone: string | null | undefined;
  whatsappText: string;
  className?: string;
}) {
  const links = phoneLinks(phone, whatsappText);
  return (
    <Card className={className}>
      <p className="text-xs font-bold uppercase tracking-wide text-brand-muted">Cliente final</p>
      <div className="mt-2 flex items-center gap-3">
        <span className="grid h-11 w-11 shrink-0 place-items-center rounded-full bg-brand-orangeSoft text-brand-orange">
          <UserRound className="h-5 w-5" />
        </span>
        <div className="min-w-0">
          <p className="truncate font-bold">{name}</p>
          {links
            ? <p className="text-base font-semibold tracking-wide">{links.display}</p>
            : phone
              ? <p className="text-sm text-brand-muted">{phone}</p>
              : <p className="text-sm text-brand-muted">Sem telefone cadastrado</p>}
        </div>
      </div>
      {links && (
        <div className="mt-4 grid grid-cols-2 gap-3">
          <a href={links.tel}><Button variant="outline" block size="lg"><Phone className="h-5 w-5" />Ligar</Button></a>
          <a href={links.whatsapp} target="_blank" rel="noopener noreferrer">
            <Button block size="lg"><MessageCircle className="h-5 w-5" />WhatsApp</Button>
          </a>
        </div>
      )}
    </Card>
  );
}
