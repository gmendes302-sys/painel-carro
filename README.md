# Painel do Carro

App web (PWA) para Android que lê, em tempo real:

- **OBD2** por um adaptador ELM327 Bluetooth BLE: rotação, velocidade, temperatura do motor, carga, acelerador, tensão, combustível, MAF, pressão do coletor e correções de combustível.
- **Bateria** pelo monitor Ancel BM200 (protocolo BM2/BM6).
- **Códigos de falha**: confirmados e pendentes; ler e apagar.
- **Dados do carro** no topo do painel: chassi (VIN) com fabricante e ano, combustível, luz de injeção, protocolo, calibração e central. Modelo, motor, nº do motor, placa e km são digitados pelo dono (o OBD2 não informa) e ficam salvos só no celular.
- **Diagnóstico com o Claude**: monta um pedido com o carro, os códigos, os sintomas e as leituras atuais e abre o Claude para pesquisar relatos de donos do mesmo modelo e o que resolveu na prática.

- **Modo desempenho**: cronometra 0–100, 60–100 e 80–120 km/h sozinho, estima a potência pela aceleração e pelo peso, registra torque, turbo e pressão do rail informados pela central e compara duas medições (por exemplo, antes e depois de um remap) com curvas de potência e torque por rotação.

- **Levantamento do carro** (⚙ → Conexões): pergunta à central tudo o que ela informa (dados em tempo real, centrais que respondem, monitores de emissão, testes internos do modo 06 com a folga até o limite, freeze frame) e gera um relatório JSON. Só leitura.
- **Histórico de viagens**: cada viagem vira um resumo (km, tempo, aquecimento, temperatura máxima, tensão, turbo em carga plena) e a aba Histórico mostra as tendências e o que cada uma pode indicar.

- **Manutenção**: plano por km e por tempo com situação de cada item (em dia, próximo, vencido), registro de serviços e alerta de vencidos. O km vem do hodômetro do carro (PID A6), quando ele informa, ou do km digitado somado às viagens gravadas. Um botão pede ao Claude o plano oficial da montadora, e a resposta é colada no app.
- **Relatório mensal com o Claude**: junta 30 dias de viagens, tendências, falhas lidas, levantamento, desempenho e manutenção num pedido de análise preventiva.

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
| `vehicle.js` | Dados do veículo (VIN, modo 09) e cadastro manual |
| `perf.js` | Cronômetro, estimativa de potência, curvas e gráfico do modo desempenho |
| `survey.js` | Levantamento do carro (modos 01, 02, 06 e 09) |
| `trips.js` | Gravação e tendências das viagens |
| `maint.js` | Plano de manutenção, situação dos itens e importação do plano do Claude |
| `report.js` | Relatório mensal para análise do Claude |
| `app.js` | Interface, alertas, gravação, diagnóstico com o Claude |

## Próximos passos

- Histórico salvo no celular e gráficos de viagem
- Análise com o Claude dentro do próprio app (via API)
- Leitura de módulos de fabricante (ABS, ASC, câmbio)
- Consumo médio estimado (MAF + velocidade)
- Versão nativa (Android) para ler em segundo plano com a tela desligada
