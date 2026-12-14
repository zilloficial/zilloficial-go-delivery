# Publicação do GO

1. Antes de integrar, crie production a partir do commit público atual. Configure frontend e API para publicar exclusivamente production, inclusive em workflows. Desative deploy de main para produção e isole previews de dados reais. Bloqueie escrita direta em production exceto pela integração, sem force push.
2. No servidor de produção, configure GO_RELEASE_TOKEN com acesso Contents de leitura e escrita somente a este repositório. Nunca use VITE_ para esse segredo. Proteja main com revisão e testes. Use builds separados para produção e homologação.
3. Integre a mudança em main e faça a primeira promoção manual por avanço direto de production até o commit revisado para instalar o painel. Confirme os dois deploys. Sirva /go-version.json e o HTML sem cache persistente e sem reescrita para a SPA.
4. Envie alterações futuras a main. Em /admin/atualizacoes consulte e revise os commits. Atualizar para todos avança production ao SHA selecionado sem sobrescrever histórico divergente. Confira o resultado nos dois serviços de hospedagem. Em falha, repita o deploy do SHA aprovado. Para desfazer, reverta em main e aprove novamente.

A aprovação não atesta sucesso do deploy. Migrações, configurações externas e lojas nativas têm processos próprios. A primeira instalação exige reabrir o app. Depois, abas ativas consultam a versão a cada dois minutos e ao voltar. O aviso permite concluir uma entrega antes de recarregar.

Teste em homologação isolada com token restrito a um repositório de teste (ajuste a constante root). Verifique 403 para equipe comum, bloqueio de revisão obsoleta, publicação da revisão exata, ausência de alterações após aprovação e aviso nas abas antigas.
