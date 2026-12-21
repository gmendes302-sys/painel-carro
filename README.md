# Painel do Carro

App web (PWA) para Android que lê, em tempo real:

- **OBD2** por um adaptador ELM327 Bluetooth BLE: rotação, velocidade, temperatura do motor, carga, acelerador, tensão, combustível, MAF, pressão do coletor e correções de combustível.
- **Bateria** pelo monitor Ancel BM200 (protocolo BM2/BM6).
- **Códigos de falha**: ler e apagar.

Também mostra alertas (superaquecimento, bateria fraca, alternador), mantém a tela ligada e exporta a sessão em CSV.

## Como usar

1. Abra o endereço do app no **Chrome do Android** (precisa ser HTTPS, por exemplo GitHub Pages).
2. Menu ⋮ → **Adicionar à tela inicial** para instalar como app.
3. Aba **Conexões** → **Conectar OBD2** e escolha o adaptador na lista. Faça o mesmo com a bateria.
4. Sem hardware? Use **Iniciar demonstração**.

> O Chrome pede permissão de Bluetooth e localização na primeira conexão. A localização do Android precisa estar ligada para buscar dispositivos BLE.

## Adaptadores recomendados

Vgate iCar Pro BLE 4.0, OBDLink CX ou Veepeak OBDCheck BLE+. Evite os clones "ELM327 v2.1" baratos.

## Rodar localmente

```bash
python3 -m http.server 8000   # abra http://localhost:8000
node test/unit.mjs            # testes de decodificação
```

## Arquivos

| Arquivo | Função |
|---|---|
| `obd.js` | Conexão BLE com o ELM327, PIDs e decodificação |
| `bm2.js` | Leitura e decifragem do monitor de bateria BM200 |
| `sim.js` | Simuladores de carro e bateria (modo demonstração) |
| `app.js` | Interface, alertas, gravação |

## Próximos passos

- Histórico salvo no celular e gráficos de viagem
- Análise com o Claude (explicar códigos de falha, tendências da bateria)
- Consumo médio estimado (MAF + velocidade)
- Versão nativa (Android) para ler em segundo plano com a tela desligada
