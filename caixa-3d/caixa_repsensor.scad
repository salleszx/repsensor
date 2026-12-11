// Caixa do RepSensor — ESP32 + MPU-6050 + bateria + carregador TP4056
// Abra no OpenSCAD (grátis): F5 = ver, F6 = renderizar, F7 = exportar STL.
// Mude "parte" para "caixa", "tampa" ou "tudo" (tudo = vista montada, só para ver).
// Medidas em milímetros. Imprima em PETG ou PLA, 0,2 mm, 20% de preenchimento, sem suporte.

parte = "tudo";        // "caixa" | "tampa" | "tudo"

// ---------- Medidas internas ----------
int_x = 76;            // comprimento interno
int_y = 50;            // largura interna
int_z = 26;            // altura interna
parede = 2.2;
fundo = 4.0;           // fundo grosso para embutir os ímãs
tampa_esp = 2.4;
raio = 4;              // canto arredondado externo

// Ímãs de neodímio (2 discos) colados por baixo
ima_d = 20.4;          // para ímã de 20 x 3 mm
ima_h = 3.2;
ima_dist = 40;         // distância entre os centros

// Parafusos da tampa: M3 x 8 nos 4 cantos
post_d = 7;
furo_guia = 2.6;
furo_passa = 3.4;

ext_x = int_x + 2 * parede;
ext_y = int_y + 2 * parede;
ext_z = int_z + fundo;
$fn = 48;

module caixa_arredondada(x, y, z, r) {
  hull() for (i = [r, x - r], j = [r, y - r]) translate([i, j, 0]) cylinder(r = r, h = z);
}

module postes() {
  for (i = [parede + post_d / 2 - 1, ext_x - parede - post_d / 2 + 1],
       j = [parede + post_d / 2 - 1, ext_y - parede - post_d / 2 + 1])
    translate([i, j, 0]) difference() {
      cylinder(d = post_d, h = ext_z);
      translate([0, 0, fundo]) cylinder(d = furo_guia, h = ext_z);
    }
}

module caixa() {
  difference() {
    union() {
      difference() {
        caixa_arredondada(ext_x, ext_y, ext_z, raio);
        translate([parede, parede, fundo]) cube([int_x, int_y, int_z + 1]);
      }
      postes();

      // Berço da bateria (Li-ion 103450: 50 x 34 x 10 mm) — lado esquerdo
      translate([parede + 4, parede + 8, fundo]) difference() {
        cube([54, 38, 4]);
        translate([2, 2, -1]) cube([50, 34, 6]);
      }

      // 2 pinos para o MPU-6050 (GY-521, furos M2,5 a ~15,2 mm) — preso firme ao fundo
      for (j = [0, 15.2]) translate([parede + 67, parede + 14 + j, fundo]) difference() {
        cylinder(d = 5.5, h = 5);
        cylinder(d = 2.2, h = 6);
      }

      // Apoios do ESP32 DevKit (51 x 28 mm) — fica por cima da bateria, a 15 mm do fundo
      for (i = [parede + 8, parede + 8 + 47], j = [parede + 10, parede + 10 + 30])
        translate([i - 2, j - 2, fundo]) cube([4, 4, 15]);
    }

    // Encaixes dos ímãs por baixo
    for (i = [-ima_dist / 2, ima_dist / 2])
      translate([ext_x / 2 + i, ext_y / 2, -0.01]) cylinder(d = ima_d, h = ima_h);

    // Rasgo USB-C do carregador TP4056 (parede direita, perto do fundo)
    translate([ext_x - parede - 1, parede + 36, fundo + 2]) cube([parede + 2, 10, 4.5]);

    // Rasgo micro-USB / USB-C do ESP32 para gravar (parede esquerda, na altura do ESP32)
    translate([-1, ext_y / 2 - 6, fundo + 15]) cube([parede + 2, 12, 7.5]);

    // Chave liga-desliga SS12D00 (parede da frente)
    translate([ext_x / 2 + 18, -1, fundo + 8]) cube([13, parede + 2, 6.5]);
  }
}

module tampa() {
  difference() {
    union() {
      caixa_arredondada(ext_x, ext_y, tampa_esp, raio);
      // aba que encaixa por dentro
      translate([parede + 0.3, parede + 0.3, -2]) difference() {
        cube([int_x - 0.6, int_y - 0.6, 2]);
        translate([1.6, 1.6, -1]) cube([int_x - 3.8, int_y - 3.8, 4]);
      }
    }
    // furos dos parafusos (com rebaixo para a cabeça)
    for (i = [parede + post_d / 2 - 1, ext_x - parede - post_d / 2 + 1],
         j = [parede + post_d / 2 - 1, ext_y - parede - post_d / 2 + 1])
      translate([i, j, -3]) {
        cylinder(d = furo_passa, h = 10);
        translate([0, 0, 3 + tampa_esp - 1.6]) cylinder(d = 6, h = 2);
      }
    // recortes nos cantos da aba para passar pelos postes
    for (i = [parede, ext_x - parede - post_d], j = [parede, ext_y - parede - post_d])
      translate([i - 0.5, j - 0.5, -3]) cube([post_d + 1, post_d + 1, 3]);
    // furo do LED (visor de 3 mm)
    translate([parede + 34, parede + 25, -3]) cylinder(d = 3.2, h = 10);
    // nome gravado
    translate([ext_x / 2, ext_y / 2 - 8, tampa_esp - 0.6])
      linear_extrude(1) text("RepSensor", size = 7, halign = "center", valign = "center",
                             font = "Liberation Sans:style=Bold");
  }
}

if (parte == "caixa") caixa();
else if (parte == "tampa") translate([0, 0, tampa_esp]) rotate([180, 0, 0]) translate([0, -ext_y, 0]) tampa();
else {
  color("#2b2f36") caixa();
  color("#e8590c") translate([0, 0, ext_z + 6]) tampa();
}
