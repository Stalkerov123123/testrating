import { NextRequest, NextResponse } from 'next/server';
import { db } from '@/lib/db';
import { fullParse, generateDemoData, checkSiteAvailability } from '@/lib/parser';

// POST /api/parse - Запуск парсинга
export async function POST(request: NextRequest) {
  try {
    const body = await request.json().catch(() => ({}));
    const useDemo = body.demo === true;

    // Создаём запись лога
    const parseLog = await db.parseLog.create({
      data: {
        status: 'in_progress',
        message: useDemo ? 'Генерация демо-данных...' : 'Проверка доступности сайта...',
      },
    });

    // Запускаем парсинг асинхронно
    (async () => {
      try {
        let veds;
        let errors: string[] = [];

        if (useDemo) {
          // Используем демо-данные для тестирования
          veds = generateDemoData();
        } else {
          // Проверяем доступность сайта
          const availability = await checkSiteAvailability();
          
          if (!availability.available) {
            await db.parseLog.update({
              where: { id: parseLog.id },
              data: {
                status: 'error',
                message: `Сайт недоступен: ${availability.message}. Используйте демо-данные для тестирования.`,
                finishedAt: new Date(),
              },
            });
            return;
          }

          const result = await fullParse();
          veds = result.veds;
          errors = result.errors;
        }

        // Если данных нет
        if (veds.length === 0) {
          await db.parseLog.update({
            where: { id: parseLog.id },
            data: {
              status: 'error',
              message: errors.length > 0 
                ? errors[0] 
                : 'Не удалось получить данные. Используйте демо-данные для тестирования.',
              finishedAt: new Date(),
            },
          });
          return;
        }

        let vedsCount = 0;
        let recordsCount = 0;

        // Сохраняем данные в БД
        for (const ved of veds) {
          // Создаём или обновляем ведомость
          const existingVed = await db.ved.findFirst({
            where: {
              faculty: ved.faculty,
              groupName: ved.groupName,
              subject: ved.subject,
              year: ved.year,
              semester: ved.semester,
              vedType: ved.vedType,
            },
          });

          let vedRecord;
          if (existingVed) {
            // Удаляем старые записи студентов
            await db.studentRecord.deleteMany({
              where: { vedId: existingVed.id },
            });

            // Обновляем ведомость
            vedRecord = await db.ved.update({
              where: { id: existingVed.id },
              data: {
                course: ved.course,
                isClosed: ved.isClosed,
                updatedAt: new Date(),
              },
            });
          } else {
            vedRecord = await db.ved.create({
              data: {
                faculty: ved.faculty,
                groupName: ved.groupName,
                course: ved.course,
                year: ved.year,
                semester: ved.semester,
                subject: ved.subject,
                vedType: ved.vedType,
                isClosed: ved.isClosed,
              },
            });
          }

          vedsCount++;

          // Создаём записи студентов
          for (const student of ved.students) {
            await db.studentRecord.create({
              data: {
                vedId: vedRecord.id,
                gradebook: student.gradebook,
                points1: student.points1,
                points2: student.points2,
                points3: student.points3,
                points4: student.points4,
                totalPoints: student.totalPoints,
                grade: student.grade,
              },
            });
            recordsCount++;
          }
        }

        // Обновляем лог
        await db.parseLog.update({
          where: { id: parseLog.id },
          data: {
            status: errors.length > 0 ? 'error' : 'success',
            message: errors.length > 0 
              ? `Завершено с ошибками: ${errors[0]}` 
              : 'Парсинг успешно завершён',
            vedsParsed: vedsCount,
            recordsParsed: recordsCount,
            finishedAt: new Date(),
          },
        });
      } catch (error) {
        console.error('Parse error:', error);
        await db.parseLog.update({
          where: { id: parseLog.id },
          data: {
            status: 'error',
            message: `Ошибка: ${error}`,
            finishedAt: new Date(),
          },
        });
      }
    })();

    return NextResponse.json({
      success: true,
      message: useDemo ? 'Генерация демо-данных запущена' : 'Парсинг запущен',
      logId: parseLog.id,
    });
  } catch (error) {
    console.error('API error:', error);
    return NextResponse.json(
      { success: false, error: 'Ошибка запуска парсинга' },
      { status: 500 }
    );
  }
}

// GET /api/parse - Получение статуса последнего парсинга
export async function GET() {
  try {
    const lastLog = await db.parseLog.findFirst({
      orderBy: { createdAt: 'desc' },
    });

    // Проверяем доступность сайта
    const availability = await checkSiteAvailability();

    return NextResponse.json({
      success: true,
      log: lastLog,
      siteAvailable: availability.available,
      siteMessage: availability.message,
    });
  } catch (error) {
    console.error('API error:', error);
    return NextResponse.json(
      { success: false, error: 'Ошибка получения статуса' },
      { status: 500 }
    );
  }
}
